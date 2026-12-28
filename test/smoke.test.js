// Testes de fumo: arranca o servidor numa porta livre, com configuração temporária, sem HA nem
// SmartThings (nada sai da máquina). Corre com: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 39000 + Math.floor(Math.random() * 1000);
const B = `http://127.0.0.1:${PORT}`;
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'domo-test-'));
let srv;

const post = (p, body, headers = { 'Content-Type': 'application/json' }) =>
  fetch(B + p, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

before(async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), CONFIG_DIR: cfg, ST_SESSION: path.join(cfg, 'sem-sessao.json'), HA_URL: '', HA_TOKEN: '', ADMIN_PIN: '' },
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${B}/api/health`)).ok) return; } catch { /* ainda a arrancar */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('o servidor não arrancou');
});
after(() => { srv?.kill(); fs.rmSync(cfg, { recursive: true, force: true }); });

test('health responde', async () => {
  const j = await (await fetch(`${B}/api/health`)).json();
  assert.equal(j.ok, true);
});

test('ficheiros estáticos: gzip e ETag', async () => {
  const r = await fetch(`${B}/js/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.equal(await r.text(), fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf-8'));
  const again = await fetch(`${B}/js/app.js`, { headers: { 'If-None-Match': r.headers.get('etag') } });
  assert.equal(again.status, 304);
});

test('sem ligações não há valores inventados', async () => {
  const s = await (await fetch(`${B}/api/state`)).json();
  assert.equal(s.climate.indoorTemp, null);
  assert.equal(s.energy.todayKwh, null);
  for (const [k, d] of Object.entries(s.devices)) {
    assert.ok(d.link === null, `${k} não devia ter ligação`);
    assert.ok(d.readOnly, `${k} devia ser só leitura`);
  }
});

test('aparelho sem ligação recusa comandos', async () => {
  const s = await (await fetch(`${B}/api/state`)).json();
  const key = Object.keys(s.devices).find(k => !s.devices[k].planned && !s.devices[k].offline) || 'smart_hub';
  const r = await post(`/api/device/${key}`, { state: true });
  assert.ok([409].includes(r.status), `esperava 409, veio ${r.status}`);
});

test('pedido de outro site é recusado', async () => {
  const r = await post('/api/device/porta_entrada', { state: false }, { 'Content-Type': 'application/json', Origin: 'http://malicioso.example' });
  assert.equal(r.status, 403);
});

test('pedido que não é JSON é recusado (sem pré-verificação do browser)', async () => {
  const r = await post('/api/device/porta_entrada', 'state=false', { 'Content-Type': 'text/plain' });
  assert.equal(r.status, 403);
});

test('JSON estragado ou enorme não deita o servidor abaixo', async () => {
  await post('/api/settings', '{isto não é json');
  await post('/api/settings', 'x'.repeat(200 * 1024)).catch(() => {});
  assert.ok((await fetch(`${B}/api/health`)).ok);
});

test('ganchos: token errado dá 403; certo grava o estado mas não faz aparecer o aparelho', async () => {
  assert.equal((await fetch(`${B}/api/hook/errado/maquina_roupa/washing`)).status, 403);
  const { hookToken } = JSON.parse(fs.readFileSync(path.join(cfg, 'local.json'), 'utf8'));
  assert.equal((await fetch(`${B}/api/hook/${hookToken}/maquina_roupa/washing`)).status, 200);
  const d = (await (await fetch(`${B}/api/state`)).json()).devices.maquina_roupa;
  assert.equal(d.link, null);      // só o que está no HA ou na SmartThings aparece
  assert.equal(d.planned, true);
});

test('o token dos ganchos nunca sai no estado nem na configuração', async () => {
  const { hookToken } = JSON.parse(fs.readFileSync(path.join(cfg, 'local.json'), 'utf8'));
  for (const p of ['/api/state', '/api/admin/config', '/api/admin/status']) {
    assert.ok(!(await (await fetch(B + p)).text()).includes(hookToken), p);
  }
});

test('cena sem SmartThings responde com erro claro', async () => {
  const r = await post('/api/scene/sala', {});
  assert.equal(r.status, 404);
  assert.match((await r.json()).detail, /SmartThings/);
});

test('pinos: guarda a posição no 3D, rejeita valores maus e repõe', async () => {
  let r = await post('/api/pin', { key: 'tv_sala', floor: '2', x: -3.2, y: 1.4, z: 0.5 });
  assert.equal(r.status, 200);
  let s = await (await fetch(`${B}/api/state`)).json();
  assert.deepEqual(s.devices.tv_sala.pin, { floor: '2', x: -3.2, y: 1.4, z: 0.5 });
  assert.equal(s.devices.tv_sala.floor, '2');
  assert.equal((await post('/api/pin', { key: 'tv_sala', floor: '9', x: 0, y: 0, z: 0 })).status, 400);
  assert.equal((await post('/api/pin', { key: 'tv_sala', floor: '2', x: 999, y: 0, z: 0 })).status, 400);
  assert.equal((await post('/api/pin', { key: 'nao_existe', floor: '2', x: 0, y: 0, z: 0 })).status, 404);
  r = await post('/api/pin', { key: 'tv_sala', clear: true });
  assert.equal(r.status, 200);
  s = await (await fetch(`${B}/api/state`)).json();
  assert.equal(s.devices.tv_sala.pin, null);
});

test('posição de uma peça guarda a rotação', async () => {
  const pin = async () => (await (await fetch(`${B}/api/state`)).json()).devices.tv_sala.pin;
  assert.equal((await post('/api/pin', { key: 'tv_sala', floor: '2', x: 1, y: 1, z: 1, ry: -90 })).status, 200);
  assert.equal((await pin()).ry, 270);
  assert.equal((await post('/api/pin', { key: 'tv_sala', floor: '2', x: 1, y: 1, z: 1, ry: 'x' })).status, 400);
  assert.equal((await post('/api/pin', { key: 'tv_sala', clear: true })).status, 200);
  assert.equal(await pin(), null);
});
