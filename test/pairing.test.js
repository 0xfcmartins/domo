const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3800 + Math.floor(Math.random() * 400);
const B = `http://127.0.0.1:${PORT}`;
const PIN = '731904';
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'domo-pair-'));
let srv;
const post = (p, body, headers = {}) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const cookieOf = r => (r.headers.get('set-cookie') || '').split(';')[0];

before(async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), CONFIG_DIR: cfg, ST_SESSION: path.join(cfg, 'sem-sessao.json'), HA_URL: '', HA_TOKEN: '', ADMIN_PIN: PIN, TRUST_LOOPBACK: '0' },
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${B}/api/health`)).ok) return; } catch { /* a arrancar */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('o servidor não arrancou');
});
after(() => { srv?.kill(); fs.rmSync(cfg, { recursive: true, force: true }); });

test('com o PIN certo o ecrã fica emparelhado e a API abre; o token não fica em claro', async () => {
  const r = await post('/api/pair', { pin: PIN, name: 'Tablet sala', role: 'tablet' });
  assert.equal(r.status, 200);
  const ck = cookieOf(r);
  assert.match(ck, /^domo=[0-9a-f]{64}$/);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Strict/);
  const me = await (await fetch(`${B}/api/auth/me`, { headers: { cookie: ck } })).json();
  assert.equal(me.paired, true);
  assert.equal((await fetch(`${B}/api/state`, { headers: { cookie: ck } })).status, 200);
  const saved = fs.readFileSync(path.join(cfg, 'auth.json'), 'utf-8');
  assert.ok(!saved.includes(ck.slice(5)), 'o token em claro não pode estar no ficheiro');
  assert.ok(!saved.includes(PIN), 'o PIN do .env não é guardado');
});

test('telemóvel: não abre portas até o admin permitir; o admin pede o PIN', async () => {
  const r = await post('/api/pair', { pin: PIN, name: 'Flip 5', role: 'telemovel' });
  const ck = cookieOf(r);
  const j = await r.json();
  assert.equal(j.device.secure, false);
  const door = await post('/api/device/porta_entrada', { state: false }, { cookie: ck });
  assert.equal(door.status, 403);
  // o admin sem PIN é recusado; com o PIN permite
  assert.equal((await post('/api/admin/secure', { id: j.device.id, secure: true }, { cookie: ck })).status, 401);
  assert.equal((await post('/api/admin/secure', { id: j.device.id, secure: true }, { cookie: ck, 'x-admin-pin': PIN })).status, 200);
  const door2 = await post('/api/device/porta_entrada', { state: false }, { cookie: ck });
  assert.notEqual(door2.status, 403);                                       // agora passa a permissão (a porta está planeada: 409)
  // revogar corta o acesso
  assert.equal((await post('/api/admin/revoke', { id: j.device.id }, { cookie: ck, 'x-admin-pin': PIN })).status, 200);
  assert.equal((await fetch(`${B}/api/state`, { headers: { cookie: ck } })).status, 401);
});

test('cookie inventado não entra', async () => {
  assert.equal((await fetch(`${B}/api/state`, { headers: { cookie: 'domo=' + 'a'.repeat(64) } })).status, 401);
});
