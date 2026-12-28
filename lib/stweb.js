// Leitura da SmartThings pela sessão da versão web (my.smartthings.com), sem a API paga.
// Uso pessoal: uma ligação socket.io (a mesma da página web) que lê os aparelhos e os estados, recebe
// os eventos em tempo real e envia comandos (patch api/device { execute, commands }), como a página faz. A sessão (cookies) é criada à mão com
//   node scripts/st-login.js
// e fica em config/st-profile/session.json (fora do git). Nada daqui vai para o SSE: só o estado da ligação.
//
// Sessão expirada → para e avisa no /admin (repetir inícios de sessão é o que dispara captchas/bloqueios).
const fs = require('fs');
const EventEmitter = require('events');

const BASE = 'https://my.smartthings.com';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const REFRESH_MS = 30 * 60e3;          // releitura de segurança (os eventos chegam em tempo real)

class SmartThingsWeb extends EventEmitter {
  constructor({ sessionPath }) {
    super();
    this.timeouts = 0;
    this.sessionPath = sessionPath;
    this.ws = null;
    this.locationId = null;
    this.scenes = [];
    this.devices = new Map();          // deviceId -> { id, name, caps: { 'cap.attr': valor }, ts: { 'cap.attr': iso }, health }
    this.connected = false;
    this.expired = false;
    this.lastError = null;
    this.since = null;
    this.lastUpdate = null;
    this.retry = 30e3;
    this.seq = 0;
    this.pending = new Map();
    this.timers = {};
  }
  get configured() { return fs.existsSync(this.sessionPath); }

  start() {
    if (!this.configured) { this.lastError = 'sem sessão (corre node scripts/st-login.js)'; return; }
    this.connect().catch(err => this.fail(err));
  }

  cookieJar() {
    const sess = JSON.parse(fs.readFileSync(this.sessionPath, 'utf-8'));
    return sess.cookies
      .filter(c => /(^|\.)my\.smartthings\.com$|^\.smartthings\.com$/.test(c.domain))
      .map(c => `${c.name}=${c.value}`).join('; ');
  }

  async connect() {
    clearTimeout(this.timers.reconnect);
    const jar = this.cookieJar();
    const res = await fetch(`${BASE}/location`, { headers: { cookie: jar, 'user-agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const loc = res.headers.get('location') || '';
    if (res.status >= 300 && res.status < 400 && /login|account\./.test(loc)) {
      this.expired = true;
      throw new Error('sessão expirada — corre node scripts/st-login.js');
    }
    const html = await res.text();
    const csrf = html.match(/csrfToken:\s*"([^"]+)"/)?.[1];
    if (!csrf) throw new Error('não encontrei o csrfToken na página (a SmartThings web mudou?)');

    const url = `wss://my.smartthings.com/socket.io/?csrfToken=${encodeURIComponent(csrf)}&x-st-client-os=unknown&x-st-client-appversion=unknown&x-st-client-devicemodel=unknown&lang=pt-PT&EIO=4&transport=websocket`;
    const ws = new WebSocket(url, { headers: { cookie: jar, 'user-agent': UA, origin: BASE } });
    this.ws = ws;
    ws.onmessage = m => this.onFrame(String(m.data));
    ws.onclose = () => { if (this.ws === ws) this.fail(new Error('ligação fechada')); };
    // uma ligação que falha antes de abrir pode não disparar o onclose
    ws.onerror = () => { if (this.ws === ws && ws.readyState !== 1) this.fail(new Error('falha na ligação')); };
  }

  // socket.io (Engine.IO v4): "0" abertura, "40" ligado, "2"/"3" ping/pong, "42[...]" evento, "43<id>[...]" resposta
  onFrame(s) {
    if (s === '2') { this.ws.send('3'); return; }
    if (s.startsWith('0')) { this.ws.send('40'); return; }
    if (s.startsWith('40')) { this.handshake().catch(err => this.fail(err)); return; }
    if (s.startsWith('44')) { this.fail(new Error(`recusado: ${s.slice(2, 120)}`)); return; }
    const ack = s.match(/^43(\d+)/);
    if (ack) {
      const p = this.pending.get(Number(ack[1]));
      if (!p) return;
      this.pending.delete(Number(ack[1]));
      clearTimeout(p.t);
      try {
        const [err, data] = JSON.parse(s.slice(ack[0].length));
        if (err) p.reject(new Error(err.message || JSON.stringify(err).slice(0, 120)));
        else { this.timeouts = 0; p.resolve(data); }
      } catch (e) { p.reject(e); }
      return;
    }
    if (s.startsWith('42')) {
      let ev;
      try { ev = JSON.parse(s.slice(2)); } catch { return; }
      const name = String(ev[0] || '');
      if (/CONTROL_EVENT|SPIGOT_EVENT/.test(name)) return;      // keep-alive da subscrição
      const de = ev[1]?.data?.deviceEvent;
      if (de?.deviceId && (!de.componentId || de.componentId === 'main')) {
        const d = this.devices.get(de.deviceId);
        if (d) {                                                 // aplica já o evento (sem esperar pela releitura)
          d.caps[`${de.capability}.${de.attribute}`] = de.value;
          d.ts[`${de.capability}.${de.attribute}`] = new Date().toISOString();
          this.lastUpdate = new Date().toISOString();
          this.emit('update');
        }
      }      // um evento de aparelho: relê os estados (barato e não depende do formato exato do evento)
      clearTimeout(this.timers.ev);
      this.timers.ev = setTimeout(() => this.readStatus().catch(err => this.fail(err)), 1500);
    }
  }

  call(method, path, ...args) { return this.callT(15000, method, path, ...args); }
  // ms: tempo máximo de espera (ligar uma TV desligada pode demorar bem mais do que ler um estado)
  callT(ms, method, path, ...args) {
    return new Promise((resolve, reject) => {
      const id = this.seq++;
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`sem resposta a ${path}`));
        // a ligação fica presa sem dar erro: depois de 2 pedidos seguidos sem resposta, recomeça
        if (++this.timeouts >= 2 && this.connected) this.fail(new Error('a SmartThings deixou de responder — a religar'));
      }, ms);
      this.pending.set(id, { resolve, reject, t });
      this.ws.send(`42${id}${JSON.stringify([method, path, ...args])}`);
    });
  }

  async handshake() {
    await this.call('authenticate', {});
    const locs = await this.call('find', 'api/location', {});
    if (!locs?.length) throw new Error('a conta não tem nenhuma localização');
    this.locationId = locs[0].locationId;
    const list = await this.call('find', 'api/device', { locationId: this.locationId, since: null, locale: { language: 'pt' } });
    (list?.data || []).forEach(v => {
      const b = v.basic || v.cloud || {};
      if (!b.deviceId) return;
      const cur = this.devices.get(b.deviceId) || { id: b.deviceId, caps: {}, ts: {} };
      cur.name = b.deviceName || cur.name || b.deviceId;
      cur.icon = b.icon || '';
      this.devices.set(b.deviceId, cur);
    });
    await this.readStatus();
    await this.call('create', 'api/subscription', { locationId: this.locationId, filters: [] }, {});
    await this.loadScenes().catch(() => { this.scenes = []; });
    this.connected = true;
    this.expired = false;
    this.lastError = null;
    this.retry = 30e3;
    this.since = new Date().toISOString();
    this.emit('connected');
    clearInterval(this.timers.refresh);
    this.timers.refresh = setInterval(() => this.readStatus().catch(err => this.fail(err)), REFRESH_MS);
  }

  async readStatus() {
    const [rows, health] = await Promise.all([
      this.call('find', 'api/device/status', { locationId: this.locationId, deviceIds: null }),
      this.call('find', 'api/device/health', { locationId: this.locationId }).catch(() => [])
    ]);
    (rows || []).forEach(r => {
      if (r.componentId && r.componentId !== 'main') return;
      const d = this.devices.get(r.deviceId) || { id: r.deviceId, name: r.deviceId, caps: {}, ts: {} };
      d.caps[`${r.capabilityId}.${r.attributeName}`] = r.value;
      d.ts[`${r.capabilityId}.${r.attributeName}`] = r.timestamp;
      this.devices.set(r.deviceId, d);
    });
    (health || []).forEach(h => { const d = this.devices.get(h.deviceId); if (d) d.health = h.state; });
    this.lastUpdate = new Date().toISOString();
    this.emit('update');
  }

  fail(err) {
    this.connected = false;
    this.lastError = err.message;
    clearInterval(this.timers.refresh);
    this.pending.forEach(p => { clearTimeout(p.t); p.reject(new Error('ligação perdida')); });
    this.pending.clear();
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch { /* já fechada */ }
    this.emit('disconnected', err);
    if (this.expired) return;                                     // espera por um novo início de sessão
    clearTimeout(this.timers.reconnect);
    this.timers.reconnect = setTimeout(() => this.connect().catch(e => this.fail(e)), this.retry);
    this.retry = Math.min(this.retry * 2, 2 * 60e3);   // no máximo 2 min entre tentativas (uma falha de rede curta não deixa horas sem estado)
  }

  // envia comandos a um aparelho: [{ component, capability, command, arguments }]
  async command(deviceId, commands) {
    if (!this.connected || !this.ws) throw new Error('SmartThings web desligada');
    const r = await this.callT(40000, 'patch', 'api/device', deviceId, { query: { execute: true, commands } }, {});
    const res = r?.data?.results?.[0];
    if (!r || (r.status && r.status >= 400) || res?.status === 'FAILED') throw new Error(`a SmartThings recusou o comando (${res?.status || r?.status || 'sem resposta'})`);
    return res?.status || 'ACCEPTED';
  }

  // cenas da SmartThings (as mesmas que a app mostra); lidas ao ligar
  async loadScenes() {
    const r = await this.call('find', 'api/scene', { locationId: this.locationId });
    const list = Array.isArray(r) ? r : r?.items || [];
    this.scenes = list.map(x => ({ id: x.id, name: x.name, devices: sceneDeviceIds(x.actions) }));
    return this.scenes;
  }
  async runScene(sceneId) {
    if (!this.connected || !this.ws) throw new Error('SmartThings web desligada');
    const r = await this.call('update', 'api/scene', sceneId, { query: { locationId: this.locationId, execute: true } }, {});
    if (r?.result !== 'Success') throw new Error(`a SmartThings não executou a cena (${r?.result || 'sem resposta'})`);
    return r.result;
  }

  // histórico de atividade (o mesmo que a página da SmartThings mostra); o servidor devolve eventos de todos os
  // aparelhos, por isso pagina e filtra pelo aparelho
  async history(deviceId, want = 30) {
    if (!this.connected || !this.ws) throw new Error('SmartThings web desligada');
    const out = [];
    let before, beforeHash;
    for (let page = 0; page < 8 && out.length < want; page++) {
      const query = { deviceId: [deviceId] };
      if (before != null) { query.before = before; query.beforeHash = beforeHash; }
      const r = await this.call('find', 'api/activity', { query });
      const list = Array.isArray(r) ? r : r?.items || [];
      if (!list.length) break;
      list.forEach(e => { if (e.deviceId === deviceId) { const it = activityItem(e); if (it) out.push(it); } });
      before = list[list.length - 1].epoch; beforeHash = list[list.length - 1].hash;
    }
    // junta repetições (o mesmo texto no mesmo minuto)
    return out.filter((it, i) => !out.slice(0, i).some(o => o.text === it.text && Math.abs(o.at - it.at) < 60000)).slice(0, want);
  }

  // recomeça depois de um novo st-login (chamado pelo /admin)
  restart() {
    this.expired = false;
    this.retry = 30e3;
    clearTimeout(this.timers.reconnect);
    try { this.ws?.close(); } catch { /* */ }
    this.ws = null;
    this.start();
  }

  list() {
    return [...this.devices.values()].map(d => ({ id: d.id, name: d.name, health: d.health || null, summary: summarize(d) }));
  }
  getStatus() {
    return { configured: this.configured, connected: this.connected, expired: this.expired, lastError: this.lastError, since: this.since, lastUpdate: this.lastUpdate, devices: this.devices.size, scenes: (this.scenes || []).map(x => x.name) };
  }
}

const ON = v => v === 'on' || v === 'active' || v === 'open' || v === 'opening';
function summarize(d) {
  const c = d.caps;
  const parts = [];
  for (const k of ['lock.lock', 'garageDoorControl.door', 'windowShade.windowShade', 'switch.switch', 'robotCleanerOperatingState.operatingState',
    'washerOperatingState.machineState', 'dryerOperatingState.machineState', 'washerOperatingState.washerJobState', 'powerMeter.power', 'temperatureMeasurement.temperature', 'motionSensor.motion']) {
    if (c[k] != null) parts.push(`${k.split('.')[1]}=${typeof c[k] === 'object' ? JSON.stringify(c[k]).slice(0, 20) : c[k]}`);
  }
  return parts.slice(0, 3).join(' · ');
}

// estado de um aparelho SmartThings -> campos do dashboard (só os que o aparelho tem)
function stToDevice(dev, d) {
  const c = d.caps;
  const out = {};
  if (d.health) out.offline = d.health === 'OFFLINE';
  if (c['healthCheck.DeviceWatch-DeviceStatus'] === 'offline') out.offline = true;
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);

  if (dev.type === 'laundry') {
    const ms = c['washerOperatingState.machineState'] ?? c['dryerOperatingState.machineState'] ?? c['samsungce.washerOperatingState.operatingState'];
    const job = String(c['washerOperatingState.washerJobState'] ?? c['dryerOperatingState.dryerJobState'] ?? c['samsungce.washerOperatingState.washerJobState'] ?? '').toLowerCase();
    if (ms != null) {
      let phase;
      if (ms === 'run' || ms === 'running') phase = /dry/.test(job) ? 'drying' : 'washing';
      else if (ms === 'pause' || ms === 'paused') phase = 'paused';
      else phase = ['washing', 'drying', 'running', 'paused'].includes(dev.phase) || /finish/.test(job) ? 'done' : (dev.phase === 'done' ? 'done' : 'idle');
      out.phase = phase;
      out.state = phase === 'washing' || phase === 'drying';
      if (phase !== dev.phase) out.phaseSince = new Date().toISOString();
      const end = c['washerOperatingState.completionTime'] ?? c['dryerOperatingState.completionTime'];
      out.endsAt = out.state && end ? end : null;
      // a Samsung só deixa arrancar de longe se o controlo remoto for ativado na própria máquina
      out.remote = String(c['remoteControlStatus.remoteControlEnabled']) === 'true';
      const prep = num(c['samsungce.washerOperatingState.remainingTime'] ?? c['samsungce.dryerOperatingState.remainingTime']);
      out.prepMin = phase === 'idle' && prep > 0 ? prep : null;       // duração do ciclo preparado
    }
  } else if (c['lock.lock'] != null) out.state = c['lock.lock'] === 'locked';
  else if (c['garageDoorControl.door'] != null) out.state = ON(c['garageDoorControl.door']);
  else if (c['windowShade.windowShade'] != null) {
    const lvl = num(c['windowShadeLevel.shadeLevel']);
    out.state = c['windowShade.windowShade'] === 'open' || (lvl != null ? lvl > 0 : ON(c['windowShade.windowShade']));
    if (lvl != null) out.position = lvl;
  } else if (c['robotCleanerOperatingState.operatingState'] != null) out.state = c['robotCleanerOperatingState.operatingState'] === 'running';
  else if (dev.type === 'camera' && c['motionSensor.motion'] != null) out.state = c['motionSensor.motion'] === 'active';
  else if (c['switch.switch'] != null) out.state = c['switch.switch'] === 'on';

  if (dev.type === 'tv' && c['mediaInputSource.inputSource'] != null) out.media = out.state ? String(c['mediaInputSource.inputSource']) : '';
  const pc = pcReport(c);
  let p = num(c['powerMeter.power']);
  if (p == null && pc) { p = pc.powerW; out.energyKwh = pc.energyKwh; }
  else if (num(c['energyMeter.energy']) != null) out.energyKwh = num(c['energyMeter.energy']);
  if (p != null) {
    if (dev.type === 'solar') out.genW = p;
    else out.powerW = p;
    if (dev.type === 'charger' || (dev.type === 'heater' && c['switch.switch'] == null)) out.state = p > 50;
  }
  const t = num(c['temperatureMeasurement.temperature']);
  if (t != null) out.tempC = t;
  if (dev.type === 'light' && out.state && num(c['switchLevel.level']) != null) out.brightness = num(c['switchLevel.level']);
  return out;
}

// pedido do dashboard (ligar/abrir/trancar… = want) -> comando SmartThings, conforme o que o aparelho tem
function stCommandFor(dev, d, want) {
  const c = d.caps;
  const cmd = (capability, command, args = []) => [{ component: 'main', capability, command, arguments: args }];
  if (dev.type === 'laundry') {
    const ms = c['washerOperatingState.machineState'] != null ? 'washerOperatingState' : c['dryerOperatingState.machineState'] != null ? 'dryerOperatingState' : null;
    return ms ? cmd(ms, 'setMachineState', [want ? 'run' : 'pause']) : null;      // retomar / pausar
  }
  if (c['lock.lock'] != null) return cmd('lock', want ? 'lock' : 'unlock');
  if (c['garageDoorControl.door'] != null) return cmd('garageDoorControl', want ? 'open' : 'close');
  if (c['doorControl.door'] != null) return cmd('doorControl', want ? 'open' : 'close');
  if (c['windowShade.windowShade'] != null) return cmd('windowShade', want ? 'open' : 'close');
  if (c['robotCleanerOperatingState.operatingState'] != null) return cmd('robotCleanerOperatingState', want ? 'start' : 'goHome');
  if (c['switch.switch'] != null) return cmd('switch', want ? 'on' : 'off');
  return null;
}

// Ficha do aparelho (o que a página da SmartThings mostra): leituras e controlos extra. Só capacidades
// conhecidas; nada de URLs de câmaras, Wi-Fi do hub, etc. Os controlos são também a lista do que o
// servidor aceita em /api/device/<id>/command.
const ST_PT = {
  open: 'Aberta', closed: 'Fechada', 'partially open': 'Entreaberta', opening: 'A abrir', closing: 'A fechar',
  locked: 'Trancada', unlocked: 'Destrancada', active: 'Movimento', inactive: 'Sem movimento',
  present: 'Presente', 'not present': 'Ausente', on: 'Ligado', off: 'Desligado',
  stopped: 'Parado', running: 'A limpar', paused: 'Em pausa', seekingCharger: 'A voltar à base', charging: 'A carregar', docked: 'Na base'
};
// modos Matter do Roborock: "Auto, Vacuum and Mop" -> "Auto · aspirar e lavar"
const MODE_PT = { Quiet: 'Silencioso', Auto: 'Auto', 'Deep Clean': 'Profunda', 'Vacuum Only': 'só aspirar', 'Mop Only': 'só lavar', 'Vacuum and Mop': 'aspirar e lavar' };
const modePt = m => (typeof m === 'string' ? m.split(', ').map(x => MODE_PT[x] ?? x).join(' · ') : m);
const ROBOT_CMD = { start: 'Limpar', pause: 'Pausa', goHome: 'Base' };
// Samsung: powerConsumptionReport = janela de ~15 min {power W, energy Wh acumulados, deltaEnergy Wh na janela}
function pcReport(c) {
  const r = c['powerConsumptionReport.powerConsumption'];
  if (!r || typeof r !== 'object') return null;
  let w = Number(r.power);
  const hours = (Date.parse(r.end) - Date.parse(r.start)) / 3.6e6;
  if (!(w > 0) && Number(r.deltaEnergy) > 0 && hours > 0) w = Number(r.deltaEnergy) / hours;   // potência média da janela
  return { powerW: Math.round(Number.isFinite(w) ? w : 0), energyKwh: Number.isFinite(Number(r.energy)) ? Math.round(Number(r.energy)) / 1000 : null };
}

function stDetails(d) {
  const c = d?.caps || {};
  const readings = [];
  const controls = [];
  const rd = (k, label, unit) => {
    const v = c[k];
    if (v == null || typeof v === 'object') return;
    readings.push({ label, value: typeof v === 'string' ? (ST_PT[v] ?? v) : v, unit: unit || '' });
  };
  rd('temperatureMeasurement.temperature', 'Temperatura', '°C');
  rd('powerMeter.power', 'Potência', 'W');
  rd('energyMeter.energy', 'Energia', 'kWh');
  const pc = pcReport(c);
  if (pc && c['powerMeter.power'] == null) {
    readings.push({ label: 'Potência', value: pc.powerW, unit: 'W' });
    if (pc.energyKwh != null) readings.push({ label: 'Energia', value: pc.energyKwh, unit: 'kWh' });
  }
  // máquinas da roupa: controlo remoto, bloqueio de crianças, tempo restante
  if (c['remoteControlStatus.remoteControlEnabled'] != null) readings.push({ label: 'Controlo remoto', value: String(c['remoteControlStatus.remoteControlEnabled']) === 'true' ? 'Ativo' : 'Desativado', unit: '' });
  if (c['samsungce.kidsLock.lockState'] === 'locked') readings.push({ label: 'Bloqueio de crianças', value: 'Ativo', unit: '' });
  const ms = c['washerOperatingState.machineState'] ?? c['dryerOperatingState.machineState'];
  const left = c['samsungce.washerOperatingState.remainingTimeStr'] ?? c['samsungce.dryerOperatingState.remainingTimeStr'];
  if ((ms === 'run' || ms === 'pause') && left) readings.push({ label: 'Tempo restante', value: String(left).replace(/^0?(\d+):(\d\d)$/, '$1 h $2 min'), unit: '' });
  // TV
  const tvOn = c['switch.switch'] === 'on';
  if (c['audioVolume.volume'] != null && c['samsungvd.deviceCategory.category'] === 'tv') {
    if (tvOn) {
      readings.push({ label: 'Entrada', value: ({ dtv: 'TV', HDMI1: 'HDMI 1', HDMI2: 'HDMI 2', HDMI3: 'HDMI 3', HDMI4: 'HDMI 4' })[c['samsungvd.mediaInputSource.inputSource']] ?? String(c['samsungvd.mediaInputSource.inputSource'] ?? '—'), unit: '' });
      const pm = c['samsungvd.pictureMode.pictureMode'] ?? c['custom.picturemode.pictureMode'];
      if (pm) readings.push({ label: 'Imagem', value: String(pm), unit: '' });
      controls.push({ kind: 'slider', label: 'Volume', cap: 'audioVolume', cmd: 'setVolume', value: Number(c['audioVolume.volume']), min: 0, max: 100, step: 1, unit: '' });
      controls.push({ kind: 'buttons', label: 'Som', cap: 'audioMute', options: [['unmute', 'Com som'], ['mute', 'Sem som']] });
    }
  }
  rd('robotCleanerOperatingState.operatingState', 'Estado');
  rd('windowShade.windowShade', 'Cortina');
  rd('contactSensor.contact', 'Contacto');
  rd('presenceSensor.presence', 'Presença');
  rd('motionSensor.motion', 'Movimento');
  const num = k => (typeof c[k] === 'number' ? c[k] : null);
  if (num('windowShadeLevel.shadeLevel') != null) controls.push({ kind: 'slider', label: 'Abertura', cap: 'windowShadeLevel', cmd: 'setShadeLevel', value: num('windowShadeLevel.shadeLevel'), min: 0, max: 100, step: 1, unit: '%' });
  if (c['windowShade.windowShade'] != null) controls.push({ kind: 'buttons', label: 'Cortina', cap: 'windowShade', options: [['open', 'Abrir'], ['pause', 'Parar'], ['close', 'Fechar']] });
  if (num('switchLevel.level') != null) controls.push({ kind: 'slider', label: 'Intensidade', cap: 'switchLevel', cmd: 'setLevel', value: num('switchLevel.level'), min: 1, max: 100, step: 1, unit: '%' });
  if (num('colorTemperature.colorTemperature') != null) controls.push({ kind: 'slider', label: 'Temperatura da cor', cap: 'colorTemperature', cmd: 'setColorTemperature', value: num('colorTemperature.colorTemperature'), min: 2200, max: 6500, step: 100, unit: 'K' });
  const robot = c['robotCleanerOperatingState.supportedCommands'];
  if (Array.isArray(robot) && robot.length) controls.push({ kind: 'buttons', label: 'Aspirador', cap: 'robotCleanerOperatingState', options: robot.map(x => [x, ROBOT_CMD[x] || x]) });
  const modes = c['mode.supportedModes'];
  if (Array.isArray(modes) && modes.length) controls.push({ kind: 'select', label: 'Modo', cap: 'mode', cmd: 'setMode', value: c['mode.mode'] ?? null, valueLabel: modePt(c['mode.mode']), options: modes.map(m => [m, modePt(m)]) });
  return { readings, controls };
}
// o pedido do tablet só passa se for um dos controlos da ficha (e com argumentos dentro dos limites)
function stCheckCommand(details, capability, command, value) {
  const ctl = (details?.controls || []).find(x => x.cap === capability);
  if (!ctl) return null;
  if (ctl.kind === 'slider') {
    const n = Number(value);
    if (command !== ctl.cmd || !Number.isFinite(n)) return null;
    return [Math.round(Math.min(ctl.max, Math.max(ctl.min, n)))];
  }
  if (ctl.kind === 'select') return command === ctl.cmd && ctl.options.some(([o]) => o === value) ? [value] : null;
  return ctl.options.some(([o]) => o === command) ? [] : null;
}

// Evento de atividade da SmartThings -> frase curta em português (ou null para o que é só ruído)
const ACT_SKIP = new Set(['power', 'energy', 'powerConsumption', 'rssi', 'lqi', 'battery', 'checkInterval', 'healthStatus', 'DeviceWatch-DeviceStatus', 'DeviceWatch-Enroll', 'supportedMachineStates', 'completionTime', 'remainingTime', 'progress', 'updatedTime', 'status']);
const ACT_VAL = {
  switch: { on: 'Ligado', off: 'Desligado' },
  lock: { locked: 'Trancada', unlocked: 'Destrancada', 'unlocked with timeout': 'Destrancada' },
  door: { open: 'Aberto', closed: 'Fechado', opening: 'A abrir', closing: 'A fechar', unknown: 'Posição desconhecida' },
  contact: { closed: 'Contacto fechado', open: 'Contacto aberto' },
  motion: { active: 'Movimento detetado', inactive: 'Sem movimento' },
  presence: { present: 'Presente', 'not present': 'Ausente' },
  machineState: { run: 'Em funcionamento', stop: 'Parada', pause: 'Em pausa' },
  windowShade: { open: 'Aberta', closed: 'Fechada', opening: 'A abrir', closing: 'A fechar', 'partially open': 'Entreaberta', unknown: 'Posição desconhecida' },
  mute: { muted: 'Sem som', unmuted: 'Com som' },
  operatingState: { docked: 'Na base', charging: 'A carregar', cleaning: 'A limpar', running: 'A limpar', paused: 'Em pausa', stopped: 'Parado', seekingCharger: 'A voltar à base', homing: 'A voltar à base', returning: 'A voltar à base', ready: 'Pronta', error: 'Erro' },
  washerJobState: { none: 'Sem ciclo', wash: 'A lavar', rinse: 'A enxaguar', spin: 'A centrifugar', preWash: 'Pré-lavagem', airWash: 'Ar fresco', finish: 'Ciclo terminado', delayWash: 'Início programado', weightSensing: 'A pesar a roupa', aiRinse: 'A enxaguar', aiSpin: 'A centrifugar', aiWash: 'A lavar', cooling: 'A arrefecer', drying: 'A secar' },
  dryerJobState: { none: 'Sem ciclo', drying: 'A secar', cooling: 'A arrefecer', finished: 'Ciclo terminado', wrinklePrevent: 'Anti-vincos', weightSensing: 'A pesar a roupa', delayWash: 'Início programado' },
  inputSource: { dtv: 'TV', digitalTv: 'TV' }
};
function activityItem(e) {
  const a = e.attributeName; const v = e.attributeValue;
  if (ACT_SKIP.has(a) || v == null || v === '') return null;
  const map = ACT_VAL[a];
  let text = null;
  if (a === 'operatingState' && /^(ready|running|paused)$/.test(String(v)) && /washer|dryer|samsungce/i.test(String(e.capability))) text = null;   // repete o machineState
  else if (map && map[v] != null) text = a === 'operatingState' || a === 'machineState' || a === 'washerJobState' || a === 'dryerJobState' ? map[v] : map[v];
  else if (a === 'shadeLevel') text = `Abertura ${v} %`;
  else if (a === 'level') text = `Intensidade ${v} %`;
  else if (a === 'colorTemperature') text = `Temperatura da cor ${v} K`;
  else if (a === 'volume') text = `Volume ${v}`;
  else if (a === 'tvChannelName') text = `Canal: ${v}`;
  else if (a === 'inputSource') text = `Entrada: ${ACT_VAL.inputSource[v] ?? v}`;
  else if (a === 'temperature') text = `${Number(v).toFixed(1).replace('.', ',')} °C`;
  else if (a === 'mode' && typeof v === 'string') text = `Modo: ${v}`;
  if (!text) return null;
  const ctx = a === 'machineState' || a === 'washerJobState' || a === 'dryerJobState' || a === 'operatingState' ? '' : '';
  return { at: e.epoch || Date.parse(e.timestamp), text: ctx + text, what: a };
}

// todos os aparelhos que uma cena comanda, também os de ações aninhadas (if, every, sleep)
function sceneDeviceIds(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach(n => sceneDeviceIds(n, out));
  else if (node && typeof node === 'object') {
    Object.entries(node).forEach(([k, v]) => (k === 'devices' && Array.isArray(v) ? v.forEach(id => typeof id === 'string' && out.add(id)) : sceneDeviceIds(v, out)));
  }
  return [...out];
}
// fechaduras e portões, mesmo os que não estão ligados a nenhum aparelho do 3D
const opensAccess = caps => Object.keys(caps || {}).some(k => /^(lock|doorControl|garageDoorControl)\./.test(k));

module.exports = { SmartThingsWeb, stToDevice, stCommandFor, stDetails, stCheckCommand, activityItem, sceneDeviceIds, opensAccess };
