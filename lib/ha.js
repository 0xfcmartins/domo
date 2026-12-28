// Ponte para o Home Assistant (o cérebro: Tapo, Shelly, Zigbee… e SmartThings só onde for preciso).
// - WebSocket (/api/websocket): estados iniciais + eventos state_changed em tempo real
// - REST (/api/services/<domínio>/<serviço>): comandos
// Sem dependências: usa o fetch e o WebSocket nativos do Node 22.
// O token nunca sai deste módulo (o estado público é getStatus()).
const { EventEmitter } = require('events');

class HomeAssistant extends EventEmitter {
  constructor({ url, token, log = console, authTimeout = 10000 }) {
    super();
    this.url = (url || '').replace(/\/+$/, '');
    this.token = token || '';
    this.log = log;
    this.authTimeout = authTimeout;
    this.states = new Map();         // entity_id -> estado HA
    this.ws = null;
    this.msgId = 1;
    this.pending = new Map();
    this.retry = 2000;
    this.stopped = false;
    this.status = { configured: this.configured, connected: false, mode: null, lastError: null, since: null, entities: 0, lastEvent: null };
  }

  get configured() { return !!(this.url && this.token); }

  getStatus() { return { ...this.status, url: this.url || null }; }

  start() {
    if (!this.configured) {
      this.status.lastError = 'HA_URL/HA_TOKEN não definidos (.env)';
      return;
    }
    if (typeof WebSocket !== 'function') {
      // Node sem WebSocket nativo: só REST, com leitura periódica
      this.status.mode = 'rest';
      this.poll();
      return;
    }
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.pollTimer);
    clearTimeout(this.reconnectTimer);
    try { this.ws?.close(); } catch { /* já fechado */ }
  }

  // ---------------------------------------------------------------- WebSocket
  connect() {
    if (this.stopped) return;
    const wsUrl = this.url.replace(/^http/, 'ws') + '/api/websocket';
    let ws;
    try { ws = new WebSocket(wsUrl); } catch (err) { return this.fail(err); }
    this.ws = ws;
    // O close() de um socket que ainda está a ligar não dispara o onclose no Node:
    // a nova tentativa tem de ser marcada aqui, uma só vez por socket.
    const drop = (err) => {
      clearTimeout(authTimer);
      if (this.ws !== ws) return;
      this.ws = null;
      if (err) this.fail(err);
      else if (this.status.connected) this.log.log('[HA] ligação perdida');
      this.status.connected = false;
      this.pending.forEach(p => p.reject(new Error('ligação fechada')));
      this.pending.clear();
      this.emit('disconnected');
      try { ws.close(); } catch { /* já fechado */ }
      this.scheduleReconnect();
    };
    const authTimer = setTimeout(() => drop(new Error('sem resposta do HA (timeout)')), this.authTimeout);
    ws.onmessage = async (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString()); } catch { return; }
      if (msg.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
      else if (msg.type === 'auth_invalid') { this.stopped = true; drop(new Error('token inválido')); }
      else if (msg.type === 'auth_ok') {
        clearTimeout(authTimer);
        this.retry = 2000;
        Object.assign(this.status, { connected: true, mode: 'ws', lastError: null, since: new Date().toISOString() });
        this.log.log(`[HA] ligado a ${this.url} (v${msg.ha_version || '?'})`);
        try {
          const states = await this.wsCall({ type: 'get_states' });
          this.setAll(states);
          await this.wsCall({ type: 'subscribe_events', event_type: 'state_changed' });
        } catch (err) { return drop(err); }
        this.emit('connected');
      } else if (msg.type === 'result' && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.success ? resolve(msg.result) : reject(new Error(msg.error?.message || 'erro do HA'));
      } else if (msg.type === 'event' && msg.event?.event_type === 'state_changed') {
        const { entity_id: id, new_state: st } = msg.event.data || {};
        if (!id) return;
        if (st) this.states.set(id, st); else this.states.delete(id);
        this.status.entities = this.states.size;
        this.status.lastEvent = new Date().toISOString();
        this.emit('state', id, st);
      }
    };
    ws.onclose = () => drop();
    ws.onerror = (ev) => { if (this.ws !== ws) return; this.status.lastError = ev?.message || 'erro de ligação ao HA'; if (ws.readyState !== 1) drop(new Error(this.status.lastError)); };
  }

  wsCall(payload, timeout = 10000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('sem ligação'));
      const id = this.msgId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, ...payload }));
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error('timeout')); }, timeout);
    });
  }

  scheduleReconnect() {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), this.retry);
    this.retry = Math.min(this.retry * 2, 60000);
  }

  fail(err) {
    this.status.lastError = String(err?.message || err);
    this.status.connected = false;
    this.log.error(`[HA] ${this.status.lastError}`);
  }

  // ---------------------------------------------------------------- REST
  async rest(method, path, body) {
    const r = await fetch(this.url + path, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) throw new Error(`HA ${method} ${path} → HTTP ${r.status}`);
    const txt = await r.text();
    return txt ? JSON.parse(txt) : null;
  }

  async refresh() {
    const states = await this.rest('GET', '/api/states');
    this.setAll(states);
    return states.length;
  }

  async poll() {
    if (this.stopped) return;
    try {
      const before = new Map(this.states);
      await this.refresh();
      Object.assign(this.status, { connected: true, lastError: null, since: this.status.since || new Date().toISOString() });
      this.states.forEach((st, id) => { if (before.get(id)?.last_updated !== st.last_updated) this.emit('state', id, st); });
    } catch (err) { this.fail(err); }
    this.pollTimer = setTimeout(() => this.poll(), 5000);
  }

  setAll(states) {
    this.states = new Map((states || []).map(s => [s.entity_id, s]));
    this.status.entities = this.states.size;
    this.states.forEach((st, id) => this.emit('state', id, st));
  }

  // Chama um serviço do HA; lança erro se falhar (o servidor devolve-o ao tablet, que volta atrás)
  async callService(domain, service, data) {
    if (!this.configured) throw new Error('Home Assistant não configurado');
    return this.rest('POST', `/api/services/${domain}/${service}`, data);
  }

  entities() {
    return [...this.states.values()].map(s => ({
      entity_id: s.entity_id,
      domain: s.entity_id.split('.')[0],
      name: s.attributes?.friendly_name || s.entity_id,
      state: s.state,
      unit: s.attributes?.unit_of_measurement || null,
      device_class: s.attributes?.device_class || null
    })).sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  }
}

// ---------------------------------------------------------------------------
// Tradução entre estados HA e dispositivos do dashboard
// ---------------------------------------------------------------------------
const OFF_STATES = new Set(['unavailable', 'unknown']);
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// estado HA -> campos do dispositivo (devolve só o que muda)
function entityToDevice(dev, st) {
  if (!st) return { offline: true };
  const domain = st.entity_id.split('.')[0];
  const s = st.state;
  const a = st.attributes || {};
  const out = { offline: OFF_STATES.has(s) };
  if (out.offline) return out;
  switch (domain) {
    case 'cover': out.state = ['open', 'opening'].includes(s); if (num(a.current_position) != null) out.position = num(a.current_position); break;
    case 'lock': out.state = s === 'locked'; break;
    case 'vacuum': out.state = ['cleaning', 'returning'].includes(s); break;
    case 'climate': out.state = s !== 'off'; if (num(a.current_temperature) != null) out.tempC = num(a.current_temperature); break;
    case 'water_heater': out.state = s !== 'off'; if (num(a.current_temperature) != null) out.tempC = num(a.current_temperature); break;
    case 'binary_sensor': out.state = s === 'on'; break;
    case 'camera': break;                                 // a câmara em si não tem ligado/desligado útil
    case 'media_player':                                  // TV: on/playing/paused/idle = ligada
      out.state = !['off', 'standby'].includes(s);
      out.media = out.state ? (a.media_title || a.source || '') : '';
      break;
    case 'sensor': {
      const v = num(s);
      if (v != null && dev.type === 'solar') out.genW = a.unit_of_measurement === 'kW' ? v * 1000 : v;
      else if (v != null && a.device_class === 'temperature') out.tempC = v;
      else if (v != null && a.device_class === 'power') out.powerW = a.unit_of_measurement === 'kW' ? v * 1000 : v;
      if (dev.type === 'laundry' && out.powerW != null) return { ...out, ...laundryFromPower(dev, out.powerW) };
      out.state = true;
      break;
    }
    default: out.state = s === 'on';                      // light, switch, fan, input_boolean, media_player…
  }
  if (domain === 'light' && out.state && dev.type === 'light' && num(a.brightness) != null) out.brightness = Math.round(num(a.brightness) / 2.55);
  return out;
}

// máquina com tomada de medição: > 8 W = a trabalhar; volta a < 8 W depois de trabalhar = pronta
function laundryFromPower(dev, w) {
  const running = w > 8;
  const phase = running ? (['washing', 'drying'].includes(dev.phase) ? dev.phase : 'running')
    : (['washing', 'drying', 'running'].includes(dev.phase) ? 'done' : (dev.phase || 'idle'));
  const out = { state: running, phase };
  if (phase !== dev.phase) out.phaseSince = new Date().toISOString();
  return out;
}

// comando do dashboard (ligar/desligar, abrir/fechar…) -> serviço HA
function deviceToService(entity, want) {
  const domain = entity.split('.')[0];
  const data = { entity_id: entity };
  switch (domain) {
    case 'cover': return [domain, want ? 'open_cover' : 'close_cover', data];
    case 'lock': return [domain, want ? 'lock' : 'unlock', data];
    case 'vacuum': return [domain, want ? 'start' : 'return_to_base', data];
    case 'button': return [domain, 'press', data];
    case 'scene': return [domain, 'turn_on', data];
    case 'light': case 'switch': case 'fan': case 'input_boolean': case 'climate': case 'water_heater': case 'media_player': case 'siren':
      return [domain, want ? 'turn_on' : 'turn_off', data];
    default: return null;                                  // sensores e câmaras: só leitura
  }
}

// tipo de cartão sugerido para uma entidade (no admin, ao importar)
function suggestType(e) {
  switch (e.domain) {
    case 'light': return 'light';
    case 'cover': return e.device_class === 'garage' || e.device_class === 'gate' ? 'blind' : (e.device_class === 'curtain' ? 'curtain' : 'blind');
    case 'lock': return 'lock';
    case 'vacuum': return 'vacuum';
    case 'climate': return 'ac';
    case 'water_heater': return 'heater';
    case 'camera': return 'camera';
    case 'media_player': return 'tv';
    case 'sensor': return e.device_class === 'power' || e.device_class === 'energy' ? 'solar' : 'hub';
    default: return 'switch';
  }
}

module.exports = { HomeAssistant, entityToDevice, deviceToService, suggestType, laundryFromPower };
