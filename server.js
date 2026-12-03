const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const CONFIG_PATH = path.join(__dirname, 'config', 'devices.json');

// Carrega estado inicial a partir de config/devices.json
let store = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
const sseClients = new Set();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2'
};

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

function broadcastState() {
  const payload = `data: ${JSON.stringify(store)}\n\n`;
  for (const res of sseClients) {
    res.write(payload);
  }
}

/**
 * Dispatcher local para hardware real na LAN (Raspberry Pi -> Shelly Gen4 / Samsung AC)
 * Descomenta os blocos fetch() quando definires os IPs estáticos em config/devices.json.
 */
async function dispatchHardwareCommand(id, dev) {
  console.log(`[HW Bridge] ${id} (${dev.driver}) -> state=${dev.state}`);

  try {
    if (dev.driver === 'shelly-switch' && dev.ip) {
      // Shelly Gen3/Gen4 RPC:
      // await fetch(`http://${dev.ip}/rpc/Switch.Set?id=${dev.channel || 0}&on=${dev.state}`);
    } else if (dev.driver === 'shelly-cover' && dev.ip) {
      // Shelly 2PM Gen4 Cover RPC:
      // const action = dev.state ? 'Cover.Open' : 'Cover.Close';
      // await fetch(`http://${dev.ip}/rpc/${action}?id=${dev.channel || 0}`);
    } else if (dev.driver === 'samsung-windfree' && dev.ip) {
      // Bridge local OCF/DTLS ou REST wrapper para Samsung WindFree:
      // await fetch(`http://localhost:8081/ac/${id}`, {
      //   method: 'POST',
      //   headers: { 'Content-Type': 'application/json' },
      //   body: JSON.stringify({ power: dev.state, targetTemp: store.climate.targetTemp })
      // });
    }
  } catch (err) {
    console.error(`[HW Bridge Error] Falha ao comunicar com ${id}:`, err.message);
  }
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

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
  if (req.method === 'GET' && url.pathname === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(store));
  }

  // API: Stream SSE em tempo real para o tablet
  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    res.write(`data: ${JSON.stringify(store)}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // API: Alternar / definir dispositivo
  if (req.method === 'POST' && url.pathname.startsWith('/api/device/')) {
    const id = url.pathname.replace('/api/device/', '');
    const dev = store.devices[id];
    if (!dev) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Dispositivo não encontrado' }));
    }
    if (dev.planned || dev.offline || ['camera', 'hub', 'solar'].includes(dev.type)) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Dispositivo sem controlo (planeado, offline ou só leitura)' }));
    }
    const body = await readJsonBody(req);
    dev.state = typeof body.state === 'boolean' ? body.state : !dev.state;
    if (dev.type === 'light') dev.powerW = dev.state ? (dev.powerW || 24) : 0;
    if (dev.type === 'ac') dev.powerW = dev.state ? 580 : 0;

    await dispatchHardwareCommand(id, dev);
    broadcastState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ id, device: dev }));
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

  // Ficheiros estáticos (public/)
  let filePath = path.join(PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' };
    // three.js local (versão fixa) fica em cache no tablet; o resto revalida sempre
    headers['Cache-Control'] = url.pathname.startsWith('/vendor/') ? 'public, max-age=604800, immutable' : 'no-cache';
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Domus 3D Dashboard ativo em http://0.0.0.0:${PORT}`);
});
