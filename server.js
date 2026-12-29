const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const zlib = require('zlib');

// .env (se existir): não substitui variáveis já definidas (no Docker vêm do env_file)
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf-8').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  });
} catch { /* sem .env */ }
const { StSessionLog } = require('./lib/stsessions');
const { StRenewer } = require('./lib/strenew');
const { EnergyLog } = require('./lib/energylog');
const { HomeAssistant, entityToDevice, deviceToService, suggestType, laundryFromPower } = require('./lib/ha');
const { writeJsonAtomic, readJsonSafe } = require('./lib/atomic');
const { backupConfig } = require('./lib/backup');
const { Auth, parseCookies } = require('./lib/auth');
const { SmartThingsWeb, stToDevice, stCommandFor, stDetails, stCheckCommand, opensAccess } = require('./lib/stweb');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const CONFIG_PATH = path.join(__dirname, 'config', 'devices.json');

// Carrega estado inicial a partir de config/devices.json
let store = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
const BASE_KEYS = new Set(Object.keys(store.devices));

// Alterações feitas no /admin: ligação dispositivo ↔ entidade HA, dispositivos importados do HA e
// ajustes (planeado, acesso rápido, nome, divisão). Ficam em config/local.json (fora do git).
// Ficheiros locais (fora do git): CONFIG_DIR permite testar com uma cópia sem mexer nos do servidor real
const CONFIG_DIR = process.env.CONFIG_DIR ? path.resolve(process.env.CONFIG_DIR) : path.join(__dirname, 'config');
const LOCAL_PATH = path.join(CONFIG_DIR, 'local.json');
let local = { map: {}, imported: {}, overrides: {}, stmap: {}, hooks: {}, pins: {} };   // pins: posição de cada aparelho no 3D
{ const saved = readJsonSafe(LOCAL_PATH, m => console.warn('[config]', m)); if (saved) local = { ...local, ...saved }; }
function saveLocal() { writeJsonAtomic(LOCAL_PATH, local); }
const KEY_RE = /^[a-z0-9_]{1,40}$/;
const TYPES = ['light', 'switch', 'blind', 'curtain', 'lock', 'charger', 'heater', 'camera', 'vacuum', 'hub', 'solar', 'ac', 'tv', 'laundry'];
// dispositivos sem comando pelo dashboard (a máquina é controlada na app SmartThings, onde está a IA)
const READONLY_TYPES = ['camera', 'hub', 'solar', 'laundry'];
const FLOORS = ['1', '2', '3', 'roof'];
// por omissão, o tablet é só controlo rápido: estes tipos ficam só no /admin (cada aparelho pode ser trocado com hideTablet)
const HIDE_ON_TABLET = ['laundry', 'heater', 'camera', 'hub'];
const OVERRIDE_KEYS = { hideTablet: 'boolean', name: 'string', short: 'string', room: 'string', floor: 'string', planned: 'boolean', quick: 'boolean', hold: 'boolean', offline: 'boolean' };
function applyLocal() {
  Object.entries(local.imported).forEach(([k, d]) => { if (!store.devices[k]) store.devices[k] = { state: false, powerW: 0, ...d, driver: 'ha' }; });
  Object.entries(local.overrides).forEach(([k, o]) => { if (store.devices[k]) Object.assign(store.devices[k], o); });
  Object.entries(local.map).forEach(([k, m]) => { if (store.devices[k] && m?.entity) store.devices[k].entity = m.entity; });
}
applyLocal();
// "planeado" de origem (config + /admin); um planeado que ganha ligação passa a aparecer no tablet
Object.values(store.devices).forEach(d => { d.plannedCfg = !!d.planned; });

// Ganchos locais (/api/hook/<token>/<chave>/<valor>): as rotinas da app SmartThings chamam-nos através
// de um driver Edge no hub (ex.: Web Requestor), na LAN e sem a API paga. O token fica em local.json.
if (!local.hookToken) {
  local.hookToken = crypto.randomBytes(12).toString('hex');
  try { saveLocal(); } catch (err) { console.error('[Ganchos] não foi possível guardar o token:', err.message); }
}
const LAUNDRY_PHASES = ['idle', 'washing', 'drying', 'running', 'paused', 'done'];
const LAUNDRY_ACTIVE = new Set(['washing', 'drying', 'running']);
const HOOK_BOOL = { on: true, off: false, open: true, closed: false, close: false, locked: true, lock: true, unlocked: false, unlock: false, true: true, false: false, '1': true, '0': false, active: true, inactive: false, motion: true, clear: false };
// valores aceites por tipo de dispositivo (o que uma rotina pode mandar)
function hookValues(dev) {
  return dev.type === 'laundry' ? [...LAUNDRY_PHASES, 'online', 'offline'] : [...Object.keys(HOOK_BOOL), 'online', 'offline'];
}
function applyHook(key, value) {
  const dev = store.devices[key];
  if (!dev || !hookValues(dev).includes(value)) return false;
  if (value === 'offline' || value === 'online') { dev.offline = value === 'offline'; return true; }
  dev.offline = false;
  if (dev.type === 'laundry') {
    if (dev.phase !== value) dev.phaseSince = new Date().toISOString();
    dev.phase = value;
    dev.state = LAUNDRY_ACTIVE.has(value);
  } else dev.state = HOOK_BOOL[value];
  return true;
}
// último valor recebido por gancho: fica em local.json e volta a aplicar-se ao arrancar
function rememberHook(key, value) {
  local.hooks = local.hooks || {};
  local.hooks[key] = { value, at: new Date().toISOString(), phaseSince: store.devices[key]?.phaseSince };
  try { saveLocal(); } catch (err) { console.error('[Ganchos] não foi possível guardar:', err.message); }
}
Object.entries(local.hooks || {}).forEach(([k, h]) => {
  if (!store.devices[k]) return;
  applyHook(k, h.value);
  if (h.phaseSince) store.devices[k].phaseSince = h.phaseSince;
});
function safeEq(given, secret) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(secret));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const tokenOk = given => safeEq(given, local.hookToken);
// Emparelhamento: o PIN da casa (ADMIN_PIN ou gerado em config/auth.json) emparelha cada ecrã uma vez;
// as escritas do /admin pedem o PIN a cada sessão. Sem PIN não há admin: nunca fica aberto.
const auth = new Auth({ dir: CONFIG_DIR, envPin: process.env.ADMIN_PIN, log: m => console.warn('[auth]', m) });
const pinOk = req => auth.pinOk(req.headers['x-admin-pin']);
const LOCAL_DEVICE = { id: 'local', name: 'Este PC (localhost)', role: 'tablet', secure: true };
const isLoopback = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
// ecrãs sem permissão não abrem portas nem portões (telemóveis, até o admin ativar)
const needsSecure = dev => !!dev && (dev.type === 'lock' || dev.secure || dev.hold);

// Registo curto de eventos (mostrado no /admin)
const eventLog = [];
function logEvent(kind, msg) {
  eventLog.push({ t: new Date().toISOString(), kind, msg });
  if (eventLog.length > 200) eventLog.shift();
}

// Definições do tablet, mudadas no operador (/operador) e aplicadas no tablet pelo SSE.
// Ficam em config/settings.json (fora do git; no Docker, no volume ./config).
const SETTINGS_PATH = path.join(CONFIG_DIR, 'settings.json');
// Predefinições iguais às de public/js/app.js (SETTINGS_DEFAULT): o servidor manda sempre o conjunto
// completo, para o tablet e o operador partirem dos mesmos valores
const SETTINGS_DEFAULTS = {
  roof: false, labels: true, petLabels: true, petModels: true,
  cardEnergy: true, cardClimate: true, cardScenes: true, planned: true,
  weatherPill: true, idleMin: 2, natal: 'auto', tabletAo: true, tabletQuality: 'auto',
  wxSim: 'auto',
  stOnly: false,           // teste: o tablet mostra só os aparelhos lidos da SmartThings
  quickKeys: null          // null = usar "quick" do devices.json; lista = escolha feita no tablet (3 toques)
};
// idleMin em minutos: 0,25 = 15 s, 0,5 = 30 s (1/3/10 ficam aceites por compatibilidade)
const SETTINGS_ALLOWED = { idleMin: [0, 0.25, 0.5, 1, 2, 3, 5, 10], tabletQuality: ['auto', 'low', 'high'], natal: ['auto', 'on', 'off'], wxSim: ['auto', 'sun', 'cloud', 'rain', 'storm', 'snow', 'fog'] };
function cleanSettings(input) {
  const out = {};
  for (const [k, def] of Object.entries(SETTINGS_DEFAULTS)) {
    const v = input?.[k];
    if (k === 'quickKeys') {                     // null ou lista curta de chaves de dispositivos
      if (v === null || (Array.isArray(v) && v.length <= 12 && v.every(x => typeof x === 'string' && /^[a-z0-9_]{1,40}$/.test(x)))) out[k] = v;
      continue;
    }
    if (typeof v !== typeof def) continue;
    if (SETTINGS_ALLOWED[k] && !SETTINGS_ALLOWED[k].includes(v)) continue;
    out[k] = v;
  }
  return out;
}
store.settings = (() => {
  const saved = readJsonSafe(SETTINGS_PATH, m => console.warn('[config]', m));
  return { ...SETTINGS_DEFAULTS, ...(saved ? cleanSettings(saved) : {}) };      // sem ficheiro: predefinições
})();
const sseClients = new Set();
const SSE_MAX = 20;
// sinal de vida: mantém a ligação viva atrás de proxies e deixa o tablet detetar uma ligação morta
// (Wi-Fi adormecido) — é um evento nomeado porque o browser não mostra comentários SSE ao JavaScript
setInterval(() => { for (const r of sseClients) r.write('event: ping\ndata: 1\n\n'); }, 25000).unref();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2'
};

// Ficheiros estáticos: ETag (recarregar só descarrega o que mudou) e gzip, guardado em memória
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.webmanifest', '.svg', '.gltf']);
const gzipCache = new Map();                     // caminho → { etag, body }
function sendStatic(req, res, url, filePath, stats) {
  const ext = path.extname(filePath).toLowerCase();
  const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    // three.js local (versão fixa) fica em cache no tablet; o resto revalida sempre
    'Cache-Control': url.pathname.startsWith('/vendor/') ? 'public, max-age=604800, immutable' : 'no-cache',
    ETag: etag
  };
  if (COMPRESSIBLE.has(ext)) headers.Vary = 'Accept-Encoding';
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const stream = () => {
    res.writeHead(200, headers);
    fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  };
  if (!COMPRESSIBLE.has(ext) || !/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return stream();
  const send = body => {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': body.length });
    res.end(body);
  };
  const hit = gzipCache.get(filePath);
  if (hit?.etag === etag) return send(hit.body);
  fs.readFile(filePath, (err, raw) => {
    if (err) return stream();
    zlib.gzip(raw, (zErr, body) => {
      if (zErr) return stream();
      gzipCache.set(filePath, { etag, body });
      send(body);
    });
  });
}

// Meteorologia IPMA — previsão diária por local (globalIdLocal 1131200 = Porto, o mais próximo de Valongo)
const IPMA_LOCAL = process.env.IPMA_LOCAL || '1131200';
let weatherCache = null;
async function getWeather() {
  if (weatherCache && Date.now() - weatherCache.fetchedAt < 30 * 60 * 1000) return weatherCache.data;
  const r = await fetch(`https://api.ipma.pt/open-data/forecast/meteorology/cities/daily/${IPMA_LOCAL}.json`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`IPMA HTTP ${r.status}`);
  const j = await r.json();
  const data = {
    local: 'Porto',
    updated: j.dataUpdate,
    days: (j.data || []).slice(0, 5).map(d => ({
      date: d.forecastDate,
      tMin: Number(d.tMin),
      tMax: Number(d.tMax),
      type: Number(d.idWeatherType),
      rain: Number(d.precipitaProb)
    }))
  };
  weatherCache = { fetchedAt: Date.now(), data };
  return data;
}

let broadcastTimer = null;
function broadcastSoon() {                      // vários eventos do HA seguidos → um só envio
  if (!broadcastTimer) broadcastTimer = setTimeout(() => { broadcastTimer = null; broadcastState(); }, 120);
}
// De onde vem cada dispositivo: 'ha' (estado e comandos), 'smartthings' (só leitura, sessão web),
// 'gancho' (só leitura, rotinas) ou null = "sem ligação" (o dashboard não inventa estados)
function refreshLinks() {
  const links = stLinks();
  const stOf = new Map([...links].map(([id, k]) => [k, id]));
  Object.entries(store.devices).forEach(([k, d]) => {
    d.link = local.map[k]?.entity ? 'ha' : stOf.has(k) ? 'smartthings' : null;   // só o que está no HA ou na SmartThings aparece
    d.planned = !!(d.plannedCfg ?? d.planned) && !d.link;
    if (d.floorCfg === undefined) d.floorCfg = d.floor;
    d.pin = local.pins?.[k] || null;                           // posição escolhida no 3D (piso + x/y/z locais ao piso)
    d.floor = d.pin?.floor ?? d.floorCfg;
    d.onTablet = d.hideTablet != null ? !d.hideTablet : !HIDE_ON_TABLET.includes(d.type);
    if (d.link !== 'smartthings') delete d.st;                 // a ficha só vale enquanto vem da SmartThings
    d.virtual = !!d.stVirtual && d.link === 'smartthings';   // dispositivo virtual na SmartThings (versão antiga)
    const stCtl = d.link === 'smartthings' && !!stCommandFor(d, stweb.devices.get(stOf.get(k)), true);
    // a máquina da roupa: pausar/retomar a meio de um ciclo; arrancar só com o controlo remoto ativado
    // na própria máquina (ciclo preparado lá — é a regra da Samsung)
    const laundryCtl = d.type === 'laundry' && stCtl && (['washing', 'drying', 'running', 'paused'].includes(d.phase) || (!!d.remote && ['idle', 'done'].includes(d.phase)));
    d.readOnly = !(d.link === 'ha' || (stCtl && (d.type !== 'laundry' ? !READONLY_TYPES.includes(d.type) : laundryCtl)));
  });
}
var stRenewer = null;
function broadcastState() {
  refreshLinks();
  store.cost = energyLog.summary(store.devices);
  store.ha = ha.getStatus();                    // só o estado da ligação (o token nunca vai para aqui)
  store.st = { ...stweb.getStatus(), renew: stRenewer?.status ?? null };   // idem: os cookies da SmartThings nunca saem do servidor
  const payload = `data: ${JSON.stringify(store)}\n\n`;
  for (const res of sseClients) {
    if (res.writableLength > 1e6) { sseClients.delete(res); res.destroy(); continue; }   // cliente parado: não acumula memória
    res.write(payload);
  }
}

// consumo medido e custos: amostra por minuto; o histórico diz quando há gente em casa, fica fora do git
let estimates = [];                             // consumos estimados à mão (config/energy-estimates.json, fora do git)
try { estimates = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'energy-estimates.json'), 'utf8')).items; }
catch (err) { if (err.code !== 'ENOENT') console.warn('[Energia] estimativas ilegíveis:', err.message); }
const energyLog = new EnergyLog({ file: path.join(CONFIG_DIR, 'energy-history.json'), estimates: Array.isArray(estimates) ? estimates : [], log: console.warn });
setInterval(() => { energyLog.tick(store.devices); energyLog.save(); broadcastSoon(); }, 60000).unref();
store.cost = energyLog.summary(store.devices);

// Home Assistant: liga ao arrancar (se HA_URL/HA_TOKEN estiverem definidos) e mantém os estados
const ha = new HomeAssistant({ url: process.env.HA_URL, token: process.env.HA_TOKEN });
function devicesFor(entityId) {
  return Object.entries(local.map).filter(([k, m]) => store.devices[k] && (m.entity === entityId || m.powerEntity === entityId || m.tempEntity === entityId));
}
function applyEntityState(id, st) {
  devicesFor(id).forEach(([k, m]) => {
    const dev = store.devices[k];
    if (m.entity === id) {
      const upd = entityToDevice(dev, st);
      if (local.overrides[k]?.offline === true) upd.offline = true;
      Object.assign(dev, upd);
    } else if (st && m.powerEntity === id) {
      const v = Number(st.state);
      if (Number.isFinite(v)) dev.powerW = st.attributes?.unit_of_measurement === 'kW' ? v * 1000 : v;
      if (Number.isFinite(v) && dev.type === 'laundry') Object.assign(dev, laundryFromPower(dev, dev.powerW));
    } else if (st && m.tempEntity === id) {
      const v = Number(st.state);
      if (Number.isFinite(v)) dev.tempC = v;
    }
  });
}
// aplica já o estado atual das entidades ligadas a um dispositivo (ao ligar no /admin)
function syncDevice(key) {
  const m = local.map[key];
  if (!m) return;
  [m.entity, m.powerEntity, m.tempEntity].filter(Boolean).forEach(id => { const st = ha.states.get(id); if (st) applyEntityState(id, st); });
}
ha.on('state', (id, st) => { applyEntityState(id, st); broadcastSoon(); });
ha.on('connected', () => { logEvent('ha', 'ligado ao Home Assistant'); broadcastSoon(); setTimeout(() => pushStToHa(true), 1000); });
ha.on('disconnected', () => { logEvent('ha', 'ligação ao Home Assistant perdida'); broadcastSoon(); });
ha.start();

// SmartThings web (só leitura, uso pessoal): aparelhos que só existem na SmartThings. Liga-se a um
// dispositivo do dashboard pelo nome igual (automático) ou pela escolha feita no /admin (local.stmap:
// deviceId -> chave, '' = não ligar). O HA tem prioridade: um dispositivo com entidade HA ignora isto.
const stweb = new SmartThingsWeb({ sessionPath: process.env.ST_SESSION || path.join(CONFIG_DIR, 'st-profile', 'session.json') });
const norm = x => String(x || '').trim().toLowerCase();
function stLinks() {
  const links = new Map();                         // deviceId -> chave
  const taken = new Set(Object.values(local.stmap || {}).filter(Boolean));
  stweb.devices.forEach((d, id) => {
    if (local.stmap && id in local.stmap) { if (local.stmap[id] && store.devices[local.stmap[id]]) links.set(id, local.stmap[id]); return; }
    // stVirtual: na SmartThings só existe um dispositivo virtual (simulação antiga, valores inventados) — não se liga pelo nome
    const free = Object.keys(store.devices).filter(k => !taken.has(k) && !store.devices[k].stVirtual);
    const k = free.find(k => norm(store.devices[k].name) === norm(d.name))           // nome igual
      || free.find(k => norm(d.name).startsWith(`${norm(store.devices[k].name)} (`)); // "Câmara Pet Care (Lavandaria)"
    if (k) { links.set(id, k); taken.add(k); }
  });
  return links;
}
const historyInflight = new Map();               // key -> promessa em curso
const historyCache = new Map();                  // key -> { t, items } do histórico da SmartThings
const stSeen = new Set();                         // aparelhos cuja fase já vem da SmartThings (e não de um gancho antigo)
function applySt() {
  stLinks().forEach((key, id) => {
    const dev = store.devices[key];
    if (!dev || local.map[key]?.entity) return;
    if (!stSeen.has(key)) {                        // 1.ª leitura: o estado de um gancho antigo não conta como ciclo
      stSeen.add(key);
      if (dev.type === 'laundry') { dev.phase = 'idle'; dev.state = false; }
    }
    const upd = { offline: false, ...stToDevice(dev, stweb.devices.get(id)), st: stDetails(stweb.devices.get(id)) };
    if (local.overrides[key]?.offline === true) upd.offline = true;
    Object.assign(dev, upd);
  });
}
stweb.on('update', () => { applySt(); broadcastSoon(); pushStToHa(); });
// sem ligação à SmartThings o estado dos seus aparelhos é velho: ficam offline até a ligação voltar
stweb.on('disconnected', () => {
  stLinks().forEach((key) => { const d = store.devices[key]; if (d && !local.map[key]?.entity) d.offline = true; });
  broadcastSoon();
});
stweb.on('connected', () => { applySt(); broadcastSoon(); });

// O HA fica com tudo: cada aparelho lido da SmartThings web vira uma entidade sensor.smartthings_* no
// HA (POST /api/states; o HA esquece-as ao reiniciar e o Domo volta a enviá-las quando se liga).
// Só espelho de leitura, para automações e histórico no HA; não aceita comandos.
const ST_PRIMARY = ['washerOperatingState.machineState', 'dryerOperatingState.machineState', 'lock.lock', 'garageDoorControl.door',
  'windowShade.windowShade', 'robotCleanerOperatingState.operatingState', 'switch.switch', 'motionSensor.motion',
  'contactSensor.contact', 'presenceSensor.presence', 'powerMeter.power', 'temperatureMeasurement.temperature'];
const haPushed = new Map();                          // entity_id -> JSON enviado (só envia o que mudou)
const slug = x => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
function stHaEntities() {
  const links = stLinks();
  const out = [];
  stweb.devices.forEach((d, id) => {
    if (!d.name || d.name === id) return;            // aparelhos sem nome (ex.: telemóvel como presença)
    const virtualTwin = Object.values(store.devices).some(x => x.stVirtual && (norm(x.name) === norm(d.name) || norm(d.name).startsWith(`${norm(x.name)} (`)));
    if (virtualTwin) return;                         // virtual da versão antiga: aparece no dashboard, não vai para o HA
    const key = links.get(id);
    const dev = key ? store.devices[key] : null;
    const caps = Object.fromEntries(Object.entries(d.caps).filter(([, v]) => v === null || typeof v !== 'object'));
    const pk = ST_PRIMARY.find(k => d.caps[k] != null);
    let state = dev?.type === 'laundry' ? dev.phase : (pk ? String(d.caps[pk]) : 'unknown');
    if (d.health === 'OFFLINE') state = 'unavailable';
    const attributes = {
      friendly_name: `${d.name} (SmartThings)`, smartthings_device_id: id, source: 'domo-smartthings-web',
      ...(key ? { domo_key: key } : {}),
      ...(pk === 'powerMeter.power' ? { unit_of_measurement: 'W', device_class: 'power', state_class: 'measurement' } : {}),
      ...(pk === 'temperatureMeasurement.temperature' ? { unit_of_measurement: '°C', device_class: 'temperature' } : {}),
      ...(dev?.type === 'laundry' && dev.endsAt ? { ends_at: dev.endsAt } : {}),
      ...caps
    };
    out.push([`sensor.smartthings_${slug(d.name)}`, { state, attributes }]);
  });
  return out;
}
let pushing = false;
async function pushStToHa(force = false) {
  if (!ha.status.connected || !stweb.connected || pushing) return;
  pushing = true;
  try {
    for (const [id, body] of stHaEntities()) {
      const sig = JSON.stringify(body);
      if (!force && haPushed.get(id) === sig) continue;
      try { await ha.rest('POST', `/api/states/${id}`, body); haPushed.set(id, sig); }
      catch (err) { logEvent('erro', `HA ${id}: ${err.message}`); break; }
    }
  } finally { pushing = false; }
}
stweb.on('connected', () => { logEvent('st', `SmartThings web ligada (${stweb.devices.size} aparelhos)`); broadcastSoon(); pushStToHa(true); });
stweb.on('disconnected', err => { logEvent('st', `SmartThings web: ${err.message}`); broadcastSoon(); });
new StSessionLog({ stweb, logPath: path.join(CONFIG_DIR, 'st-sessions.log'), statePath: path.join(CONFIG_DIR, 'st-sessions.state.json') }).start();
// opcional (ST_AUTO_LOGIN=1): volta a entrar na SmartThings quando a sessão expira
if (process.env.ST_AUTO_LOGIN === '1') {
  stRenewer = new StRenewer({ stweb, script: path.join(__dirname, 'scripts', 'st-renew.js'), statePath: path.join(CONFIG_DIR, 'st-renew.state.json'), log: m => { console.log(`[ST] ${m}`); logEvent('st', m); }, onChange: () => broadcastSoon() });
  stRenewer.start();
}
stweb.start();

async function dispatchHardwareCommand(id, dev) {
  console.log(`[HW Bridge] ${id} (${dev.driver}) -> state=${dev.state}`);
  logEvent('cmd', `${id} → ${dev.state ? 'ligar/abrir' : 'desligar/fechar'}`);

  // Dispositivo ligado a uma entidade do HA: o comando vai pelo HA e um erro volta para o tablet
  const m = local.map[id];
  if (m?.entity) {
    const svc = deviceToService(m.entity, dev.state);
    if (!svc) throw new Error(`a entidade ${m.entity} é só de leitura`);
    await ha.callService(...svc);
    return;
  }
  // SmartThings web: o mesmo comando que a página my.smartthings.com envia
  const stId = [...stLinks()].find(([, k]) => k === id)?.[0];
  if (stId) {
    const cmds = stCommandFor(dev, stweb.devices.get(stId), dev.type === 'laundry' ? !['washing', 'drying', 'running'].includes(dev.phase) : dev.state);   // roupa: arrancar/retomar vs pausar
    if (!cmds) throw new Error('este aparelho não tem comando disponível pela SmartThings');
    await stweb.command(stId, cmds);
    logEvent('st', `${id} → ${cmds[0].capability}.${cmds[0].command}`);
    return;
  }
  throw new Error('sem ligação de controlo (liga-o no /admin ao Home Assistant ou à SmartThings)');
}

// corpo JSON com limite (64 KB); um pedido estragado dá {} e nunca deita o servidor abaixo
const BODY_MAX = 64 * 1024;
function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    let done = false;
    const end = v => { if (!done) { done = true; resolve(v); } };
    req.on('data', chunk => {
      body += chunk;
      if (body.length > BODY_MAX) { end({}); req.destroy(); }
    });
    req.on('end', () => {
      try { end(body ? JSON.parse(body) : {}); } catch { end({}); }
    });
    req.on('error', () => end({}));
  });
}

// Pedidos que mudam alguma coisa: só JSON (obriga o browser a pedir licença antes de um pedido vindo
// de outro site) e, se o browser disser a origem, tem de ser esta casa. Os ganchos têm token próprio.
function crossSiteBlocked(req, url) {
  if (req.method !== 'POST' || !url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/hook/')) return null;
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch { /* origem inválida */ }
    if (host !== req.headers.host) return 'origem não autorizada';
  }
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return 'pedido tem de ser JSON';
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (err) {                                  // um erro numa rota nunca deita o servidor abaixo
    console.error('[pedido]', req.method, req.url, err);
    logEvent('erro', `${req.method} ${req.url?.split('?')[0]}: ${err.message}`);
    if (!res.headersSent) json(res, 500, { error: 'Erro interno', detail: err.message });
    else res.end();
  }
});
process.on('unhandledRejection', err => { console.error('[unhandledRejection]', err); });
process.on('uncaughtException', err => { console.error('[uncaughtException]', err); });

// Hosts aceites no cabeçalho Host: protege contra "DNS rebinding" (um site externo a falar com o servidor da casa)
function hostAllowed(hostHeader) {
  const h = String(hostHeader || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  if (!h) return false;
  const os = require('os');
  const ok = new Set(['localhost', '127.0.0.1', '::1', os.hostname().toLowerCase(), `${os.hostname().toLowerCase()}.local`, ...lanIps()]);
  String(process.env.ALLOWED_HOSTS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean).forEach(x => ok.add(x));
  return ok.has(h);
}
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

async function handle(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP);
  if (!hostAllowed(req.headers.host)) { res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Host não autorizado (define ALLOWED_HOSTS no .env se usas outro nome)'); }
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // o editor de posições é embutido no /admin (mesma origem); o resto não pode ser embutido
  if (url.pathname === '/' && url.searchParams.has('posicionar')) res.setHeader('Content-Security-Policy', CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));

  // Quem é este ecrã? O PC do servidor (localhost) é de confiança; os outros têm de estar emparelhados
  req.device = (process.env.TRUST_LOOPBACK !== '0' && isLoopback(req)) ? LOCAL_DEVICE : auth.verify(parseCookies(req.headers.cookie).domo);

  const blocked = crossSiteBlocked(req, url);
  if (blocked) return json(res, 403, { error: 'Pedido recusado', detail: blocked });

  // Emparelhar este ecrã com o PIN da casa (devolve um cookie; no servidor só fica o hash)
  if (req.method === 'POST' && url.pathname === '/api/pair') {
    const b = await readJsonBody(req);
    const r = auth.pair(b.pin, { name: b.name, role: b.role, ip: req.socket.remoteAddress });
    if (r.error) { logEvent('erro', `emparelhamento recusado (${req.socket.remoteAddress}): ${r.error}`); return json(res, r.retryS ? 429 : 403, r); }
    const secure = req.socket.encrypted || /^https/i.test(req.headers['x-forwarded-proto'] || '') ? '; Secure' : '';
    res.setHeader('Set-Cookie', `domo=${r.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${secure}`);
    logEvent('admin', `ecrã emparelhado: ${r.device.name} (${r.device.role})`);
    return json(res, 200, { ok: true, device: r.device });
  }
  if (req.method === 'GET' && url.pathname === '/api/auth/me') {
    return json(res, 200, { paired: !!req.device, local: req.device === LOCAL_DEVICE, device: req.device && req.device !== LOCAL_DEVICE ? auth.view(req.device) : null });
  }
  // tudo o resto da API exige um ecrã emparelhado (os ganchos têm o token próprio no caminho)
  if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/hook/') && url.pathname !== '/api/health' && !req.device) {
    return json(res, 401, { error: 'ecrã não emparelhado', pair: true });
  }

  // Estado do serviço (Docker HEALTHCHECK, monitorização)
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return json(res, 200, { ok: true, uptimeS: Math.round((Date.now() - startedAt) / 1000), ha: !!ha.status?.connected, smartthings: !!stweb.connected });
  }

  // API: Meteorologia (IPMA, previsão diária). Cache de 30 min no Pi — o tablet não precisa de internet.
  if (req.method === 'GET' && url.pathname === '/api/weather') {
    try {
      const data = await getWeather();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(data));
    } catch (err) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Meteorologia indisponível', detail: String(err.message || err) }));
    }
  }

  // API: Estado completo
  // histórico de atividade de um aparelho da SmartThings (leitura; em cache 20 s)
  const hm = req.method === 'GET' && url.pathname.match(/^\/api\/device\/([a-z0-9_]+)\/history$/);
  if (hm) {
    const key = hm[1];
    const dev = store.devices[key];
    const stId = dev && [...stLinks()].find(([, k]) => k === key)?.[0];
    if (!stId) return json(res, 404, { error: 'sem histórico', detail: 'este aparelho não está na SmartThings' });
    const c = historyCache.get(key);
    if (c && Date.now() - c.t < 20000) return json(res, 200, { items: c.items });
    try {
      // vários ecrãs a pedir o mesmo aparelho partilham um só pedido à SmartThings
      if (!historyInflight.has(key)) historyInflight.set(key, stweb.history(stId, 40).finally(() => historyInflight.delete(key)));
      const items = await historyInflight.get(key);
      historyCache.set(key, { t: Date.now(), items });
      return json(res, 200, { items });
    } catch (err) { return json(res, 502, { error: 'histórico indisponível', detail: String(err.message || err) }); }
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    refreshLinks();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(store));
  }

  // API: Stream SSE em tempo real para o tablet
  if (req.method === 'GET' && url.pathname === '/api/events') {
    if (sseClients.size >= SSE_MAX) return json(res, 503, { error: 'ligações a mais', detail: 'fecha outro ecrã e tenta de novo' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    refreshLinks();
    res.write(`data: ${JSON.stringify(store)}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // API: controlos da ficha (nível da cortina, intensidade, temperatura da cor, modos do aspirador…)
  const cmdRoute = req.method === 'POST' && url.pathname.match(/^\/api\/device\/([^/]+)\/command$/);
  if (cmdRoute) {
    const id = decodeURIComponent(cmdRoute[1]);
    const dev = store.devices[id];
    if (!dev) return json(res, 404, { error: 'Dispositivo não encontrado' });
    if (needsSecure(dev) && !req.device.secure) return json(res, 403, { error: 'Sem permissão', detail: 'este ecrã não pode abrir portas nem portões (ativa-o no /admin)' });
    refreshLinks();
    const stId = [...stLinks()].find(([, k]) => k === id)?.[0];
    if (dev.link !== 'smartthings' || !stId) return json(res, 409, { error: 'Sem controlo', detail: `${dev.name}: estes controlos vêm da SmartThings` });
    if (dev.offline) return json(res, 409, { error: 'Offline', detail: `${dev.name} está offline` });
    const body = await readJsonBody(req);
    const capability = String(body.capability || '');
    const command = String(body.command || '');
    const args = stCheckCommand(dev.st, capability, command, body.value);
    if (!args) return json(res, 400, { error: 'Comando não permitido', detail: `${capability}.${command}` });
    try {
      await stweb.command(stId, [{ component: 'main', capability, command, arguments: args }]);
      logEvent('st', `${id} → ${capability}.${command}${args.length ? ` ${args[0]}` : ''}`);
      return json(res, 200, { ok: true });
    } catch (err) {
      logEvent('erro', `${id}: ${err.message}`);
      return json(res, 502, { error: 'O comando não chegou ao dispositivo', detail: err.message });
    }
  }

  // API: Alternar / definir dispositivo
  if (req.method === 'POST' && url.pathname.startsWith('/api/device/')) {
    const id = url.pathname.replace('/api/device/', '');
    const dev = store.devices[id];
    if (!dev) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Dispositivo não encontrado' }));
    }
    if (needsSecure(dev) && !req.device.secure) return json(res, 403, { error: 'Sem permissão', detail: 'este ecrã não pode abrir portas nem portões (ativa-o no /admin)' });
    if (dev.planned || dev.offline || (READONLY_TYPES.includes(dev.type) && dev.type !== 'laundry')) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Dispositivo sem controlo (planeado, offline ou só leitura)' }));
    }
    refreshLinks();
    if (dev.readOnly) {                           // HA ou SmartThings com comando conhecido; o resto é só leitura
      const why = dev.link === 'smartthings' ? 'não tem comando disponível pela SmartThings — usa a app SmartThings'
        : dev.link === 'gancho' ? 'só recebe o estado pelas rotinas SmartThings — usa a app'
        : 'ainda sem ligação — liga-o a uma entidade do Home Assistant no /admin';
      res.writeHead(409, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Sem controlo', detail: `${dev.name}: ${why}` }));
    }
    const body = await readJsonBody(req);
    if ((dev.type === 'lock' || dev.secure) && typeof body.state !== 'boolean') {   // porta e portão: nunca às cegas
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Indica o estado pretendido', detail: 'state: true/false' }));
    }
    const prev = { state: dev.state, powerW: dev.powerW };
    dev.state = typeof body.state === 'boolean' ? body.state : !dev.state;
    try {
      await dispatchHardwareCommand(id, dev);
    } catch (err) {
      Object.assign(dev, prev);
      logEvent('erro', `${id}: ${err.message}`);
      broadcastState();
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'O comando não chegou ao dispositivo', detail: err.message }));
    }
    broadcastState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ id, device: dev }));
  }

  // API: posição de um aparelho no 3D { key, floor, x, y, z } ou { key, clear: true } (como o mapa da SmartThings)
  if (req.method === 'POST' && url.pathname === '/api/pin') {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const b = await readJsonBody(req);
    if (!store.devices[b?.key]) return send(404, { error: 'aparelho desconhecido' });
    local.pins = local.pins || {};
    if (b.clear) delete local.pins[b.key];
    else {
      const n = ['x', 'y', 'z'].map(c => Number(b[c]));
      if (!['1', '2', '3'].includes(String(b.floor)) || n.some(v => !Number.isFinite(v) || Math.abs(v) > 60)) return send(400, { error: 'posição inválida' });
      const ry = Number(b.ry || 0);                             // rotação da peça, em graus
      if (!Number.isFinite(ry)) return send(400, { error: 'posição inválida' });
      local.pins[b.key] = { floor: String(b.floor), x: +n[0].toFixed(2), y: +n[1].toFixed(2), z: +n[2].toFixed(2) };
      if (Math.round(ry) % 360) local.pins[b.key].ry = ((Math.round(ry) % 360) + 360) % 360;
    }
    saveLocal();
    refreshLinks();
    broadcastState();
    logEvent('admin', `${b.clear ? 'pino removido' : 'pino posto'}: ${b.key}`);
    return send(200, { ok: true });
  }

  // API: cenas — corre a cena com o mesmo nome na SmartThings (Em casa, Cinema Suite, Sala)
  if (req.method === 'POST' && url.pathname.startsWith('/api/scene/')) {
    const key = url.pathname.replace('/api/scene/', '');
    const want = { em_casa: 'em casa', cinema_suite: 'cinema suite', sala: 'sala' }[key];
    const sc = want && (stweb.scenes || []).find(x => x.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim() === want);
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (!sc) return send(404, { error: 'Cena não encontrada na SmartThings', detail: stweb.connected ? 'cria uma cena com este nome na app' : 'SmartThings web desligada' });
    const links = stLinks();
    if (!req.device.secure && sc.devices.some(id => needsSecure(store.devices[links.get(id)]) || opensAccess(stweb.devices.get(id)?.caps))) {
      return send(403, { error: 'Sem permissão', detail: 'esta cena mexe na porta ou no portão: este ecrã não a pode correr' });
    }
    try {
      await stweb.runScene(sc.id);
      logEvent('st', `cena «${sc.name}» executada`);
      return send(200, { ok: true, scene: sc.name, devices: sc.devices.length });
    } catch (err) {
      logEvent('erro', `cena ${sc.name}: ${err.message}`);
      return send(502, { error: 'A cena não correu', detail: err.message });
    }
  }

  // API: Temperatura alvo climatização
  if (req.method === 'POST' && url.pathname === '/api/climate') {
    const body = await readJsonBody(req);
    if (typeof body.targetTemp === 'number') {
      store.climate.targetTemp = Math.min(30, Math.max(16, body.targetTemp));
    }
    if (['auto', 'frio', 'calor', 'eco'].includes(body.mode)) {
      store.climate.mode = body.mode;
    }
    broadcastState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(store.climate));
  }

  // ---------------------------------------------------------------- /admin
  if (url.pathname.startsWith('/api/admin/')) return handleAdmin(req, res, url);

  // Ganchos das rotinas SmartThings (GET ou POST; tudo no caminho, sem corpo)
  if (url.pathname.startsWith('/api/hook/') && (req.method === 'GET' || req.method === 'POST')) {
    const [token, key, value] = url.pathname.slice('/api/hook/'.length).split('/').map(x => decodeURIComponent(x || ''));
    const reply = (code, msg) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(msg); };
    if (!token || !tokenOk(token)) return reply(403, 'token errado');
    if (!store.devices[key]) return reply(404, 'dispositivo desconhecido');
    const v = String(value).toLowerCase();
    if (!applyHook(key, v)) return reply(400, `valor inválido; aceites: ${hookValues(store.devices[key]).join(', ')}`);
    rememberHook(key, v);
    logEvent('hook', `${key} → ${v}`);
    broadcastSoon();
    return reply(200, 'ok');
  }
  if (url.pathname === '/admin/') {
    res.writeHead(301, { Location: `/admin${url.search}` });
    return res.end();
  }

  // Versão de operador (PC local): a mesma página, com energia, animais e definições
  if (url.pathname === '/operador/') {
    res.writeHead(301, { Location: `/operador${url.search}` });   // os recursos são relativos a /
    return res.end();
  }
  const page = url.pathname === '/' || url.pathname === '/operador' ? '/index.html' : url.pathname === '/admin' ? '/admin.html' : url.pathname;

  // API: Definições do tablet (só as chaves conhecidas; as de desempenho ficam em cada dispositivo)
  if (req.method === 'POST' && url.pathname === '/api/settings') {
    const next = { ...store.settings, ...cleanSettings(await readJsonBody(req)) };
    try {
      writeJsonAtomic(SETTINGS_PATH, next);
    } catch (err) {
      console.error('[Definições] não foi possível guardar:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Não foi possível guardar as definições' }));
    }
    store.settings = next;
    broadcastState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(store.settings));
  }

  // Ficheiros estáticos (public/)
  let filePath = path.join(PUBLIC_DIR, page);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404);
      return res.end('Not found');
    }
    sendStatic(req, res, url, filePath, stats);
  });
}

// ---------------------------------------------------------------------------
// API do /admin. Leitura livre na LAN; alterações pedem o PIN se ADMIN_PIN estiver definido (.env)
// ---------------------------------------------------------------------------
const startedAt = Date.now();
function lanIps() {
  return Object.values(require('os').networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
async function handleAdmin(req, res, url) {
  const route = url.pathname.replace('/api/admin/', '');
  if (req.method === 'GET') {
    if (route === 'status') {
      return json(res, 200, {
        ha: ha.getStatus(),
        pinRequired: true,
        uptimeS: Math.round((Date.now() - startedAt) / 1000),
        node: process.version,
        clients: sseClients.size,
        devices: Object.keys(store.devices).length,
        mapped: Object.keys(local.map).length,
        imported: Object.keys(local.imported).length
      });
    }
    if (route === 'pairing') return json(res, 200, { devices: auth.list(), pinFromEnv: auth.pinFromEnv, you: req.device === LOCAL_DEVICE ? 'local' : req.device?.id });
    if (route === 'config') {
      const { hookToken, ...pub } = local;        // o token dos ganchos só sai por /hooks
      return json(res, 200, { local: pub, baseKeys: [...BASE_KEYS], types: TYPES, floors: FLOORS });
    }
    if (route === 'hooks') {                      // URLs prontos a copiar para o Web Requestor
      if (!pinOk(req)) return json(res, 401, { error: 'PIN errado' });
      const shown = d => d.type === 'laundry' ? hookValues(d)
        : [...({ lock: ['locked', 'unlocked'], blind: ['open', 'closed'], curtain: ['open', 'closed'], camera: ['motion', 'clear'] }[d.type] || ['on', 'off']), 'offline', 'online'];
      const devices = Object.entries(store.devices).map(([k, d]) => ({ key: k, name: d.name, type: d.type, values: shown(d) }));
      return json(res, 200, { token: local.hookToken, port: Number(PORT), lanIps: lanIps(), devices });
    }
    if (route === 'entities') {
      if (url.searchParams.get('refresh') === '1' && ha.configured) {
        try { await ha.refresh(); } catch (err) { return json(res, 502, { error: err.message }); }
      }
      const used = new Map(Object.entries(local.map).map(([k, m]) => [m.entity, k]));
      return json(res, 200, { entities: ha.entities().map(e => ({ ...e, suggestedType: suggestType(e), usedBy: used.get(e.entity_id) || null })) });
    }
    if (route === 'tariff') return json(res, 200, { tariffs: energyLog.tariffs });
    if (route === 'log') return json(res, 200, { log: eventLog.slice(-100).reverse() });
    if (route === 'st') {
      const links = stLinks();
      return json(res, 200, { status: stweb.getStatus(), devices: stweb.list().map(d => ({ ...d, linkedTo: links.get(d.id) || null, explicit: d.id in (local.stmap || {}) })) });
    }
    return json(res, 404, { error: 'rota desconhecida' });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'método não suportado' });
  if (!pinOk(req)) return json(res, 401, { error: 'PIN errado' });
  const body = await readJsonBody(req);
  if (route === 'revoke') { const okR = auth.revoke(String(body.id)); logEvent('admin', `ecrã revogado: ${body.id}`); return json(res, okR ? 200 : 404, { ok: okR, devices: auth.list() }); }
  if (route === 'secure') { const okS = auth.setSecure(String(body.id), !!body.secure); logEvent('admin', `ecrã ${body.id}: abrir portas ${body.secure ? 'permitido' : 'recusado'}`); return json(res, okS ? 200 : 404, { ok: okS, devices: auth.list() }); }
  if (route === 'tariff') {                      // tarifa da eletricidade, com data de início
    const okT = energyLog.setTariff(body);
    if (okT) { logEvent('admin', `tarifa a partir de ${body.from}`); broadcastState(); }
    return json(res, okT ? 200 : 400, okT ? { ok: true, tariffs: energyLog.tariffs } : { error: 'Valores inválidos' });
  }
  const key = String(body.key || '');
  const ok = () => {
    try { saveLocal(); } catch (err) { return json(res, 500, { error: `não foi possível guardar: ${err.message}` }); }
    broadcastState();
    const { hookToken, ...pub } = local;
    return json(res, 200, { ok: true, local: pub });
  };

  if (route === 'map') {                         // { key, entity|null, powerEntity?, tempEntity? }
    if (!store.devices[key]) return json(res, 404, { error: 'dispositivo desconhecido' });
    if (!body.entity) {
      delete local.map[key];
      delete store.devices[key].entity;
      logEvent('admin', `${key}: desligado do HA`);
      return ok();
    }
    const ent = String(body.entity);
    if (!/^[a-z_]+\.[a-z0-9_]+$/.test(ent)) return json(res, 400, { error: 'entity_id inválido' });
    const m = { entity: ent };
    ['powerEntity', 'tempEntity'].forEach(f => { if (body[f] && /^[a-z_]+\.[a-z0-9_]+$/.test(body[f])) m[f] = String(body[f]); });
    local.map[key] = m;
    store.devices[key].entity = ent;
    syncDevice(key);
    logEvent('admin', `${key} ↔ ${ent}`);
    return ok();
  }
  if (route === 'import') {                      // { entity, key, name, room, floor, type }
    const ent = String(body.entity || '');
    if (!/^[a-z_]+\.[a-z0-9_]+$/.test(ent)) return json(res, 400, { error: 'entity_id inválido' });
    const k = key || ent.split('.')[1].slice(0, 40);
    if (!KEY_RE.test(k)) return json(res, 400, { error: 'chave inválida (a-z, 0-9, _)' });
    if (store.devices[k]) return json(res, 409, { error: 'já existe um dispositivo com essa chave' });
    if (!TYPES.includes(body.type)) return json(res, 400, { error: 'tipo inválido' });
    if (!FLOORS.includes(String(body.floor))) return json(res, 400, { error: 'piso inválido' });
    const d = { name: String(body.name || ent).slice(0, 60), room: String(body.room || '').slice(0, 40), floor: String(body.floor), type: body.type };
    local.imported[k] = d;
    local.map[k] = { entity: ent };
    store.devices[k] = { state: false, powerW: 0, ...d, driver: 'ha', entity: ent };
    syncDevice(k);
    logEvent('admin', `importado ${ent} como ${k}`);
    return ok();
  }
  if (route === 'remove') {                      // só dispositivos importados
    if (!local.imported[key]) return json(res, 400, { error: 'só se removem dispositivos importados do HA' });
    delete local.imported[key];
    delete local.map[key];
    delete local.overrides[key];
    delete store.devices[key];
    logEvent('admin', `removido ${key}`);
    return ok();
  }
  if (route === 'device') {                      // ajustes: { key, name?, room?, planned?, quick?, … }
    const dev = store.devices[key];
    if (!dev) return json(res, 404, { error: 'dispositivo desconhecido' });
    const o = local.overrides[key] || {};
    Object.entries(OVERRIDE_KEYS).forEach(([f, t]) => {
      if (!(f in body)) return;
      if (body[f] === null) { delete o[f]; return; }
      if (typeof body[f] !== t) return;
      if (f === 'floor' && !FLOORS.includes(body[f])) return;
      o[f] = t === 'string' ? body[f].slice(0, 60) : body[f];
      dev[f] = o[f];
    });
    local.overrides[key] = o;
    if ('planned' in body) dev.plannedCfg = !!(o.planned ?? dev.plannedCfg);
    logEvent('admin', `${key}: ${JSON.stringify(body)}`);
    return ok();
  }
  if (route === 'stmap') {                       // { deviceId, key|null } (null = não ligar)
    const id = String(body.deviceId || '');
    if (!stweb.devices.has(id)) return json(res, 404, { error: 'aparelho SmartThings desconhecido' });
    if (body.key && !store.devices[body.key]) return json(res, 404, { error: 'dispositivo desconhecido' });
    local.stmap = local.stmap || {};
    if (body.key === undefined) delete local.stmap[id];            // volta ao automático (nome igual)
    else local.stmap[id] = body.key || '';
    applySt();
    logEvent('admin', `SmartThings ${stweb.devices.get(id).name} → ${body.key || '—'}`);
    return ok();
  }
  if (route === 'st-restart') {                  // depois de correr scripts/st-login.js
    stweb.restart();
    return json(res, 200, { ok: true });
  }
  if (route === 'hook-token') {                  // gera um token novo (os URLs antigos deixam de funcionar)
    local.hookToken = crypto.randomBytes(12).toString('hex');
    logEvent('admin', 'token dos ganchos renovado');
    return ok();
  }
  if (route === 'ha-reconnect') {
    if (!ha.configured) return json(res, 400, { error: 'define HA_URL e HA_TOKEN no .env e reinicia o servidor' });
    try { const n = await ha.refresh(); return json(res, 200, { ok: true, entities: n }); } catch (err) { return json(res, 502, { error: err.message }); }
  }
  return json(res, 404, { error: 'rota desconhecida' });
}

// Ligações keep-alive: o Node fecha-as após 5 s parado e o browser pode reutilizar uma que está a
// fechar ("Failed to fetch" no arranque lento do tablet). Mais tempo que o browser evita a corrida.
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

// cópia diária da configuração: ao arrancar e de 6 em 6 horas (só cria se ainda não houver a do dia)
backupConfig(CONFIG_DIR, { log: m => logEvent('backup', m) });
setInterval(() => backupConfig(CONFIG_DIR, { log: m => logEvent('backup', m) }), 6 * 3600e3).unref();
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Domus 3D Dashboard ativo em http://0.0.0.0:${PORT}`);
  console.log(`[auth] PIN de emparelhamento: ${auth.pin}${auth.pinFromEnv ? ' (ADMIN_PIN do .env)' : ' (gerado; guardado em config/auth.json)'} — usa-o em cada tablet/telemóvel novo`);
});
