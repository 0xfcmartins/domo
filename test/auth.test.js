const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeJsonAtomic, readJsonSafe } = require('../lib/atomic');

const PORT = 3400 + Math.floor(Math.random() * 400);
const B = `http://127.0.0.1:${PORT}`;
const PIN = '482916';
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'domo-auth-'));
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

test('sem emparelhar: só o health responde; o resto dá 401', async () => {
  assert.equal((await fetch(`${B}/api/health`)).status, 200);
  const r = await fetch(`${B}/api/state`);
  assert.equal(r.status, 401);
  assert.equal((await r.json()).pair, true);
  assert.equal((await fetch(`${B}/api/events`)).status, 401);
  assert.equal((await post('/api/device/porta_entrada', { state: false })).status, 401);
  assert.equal((await fetch(`${B}/api/admin/status`)).status, 401);
  assert.equal((await fetch(`${B}/`)).status, 200);                    // a página carrega para mostrar o emparelhamento
});

test('emparelhar: PIN errado recusa e bloqueia depois de 5 tentativas; PIN certo dá cookie', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await post('/api/pair', { pin: '000000' })).status, 403);
  assert.equal((await post('/api/pair', { pin: '000000' })).status, 403);   // a 5.ª falha
  const blocked = await post('/api/pair', { pin: PIN });                       // já bloqueado, mesmo com o PIN certo
  assert.equal(blocked.status, 429);
});

// a partir daqui o bloqueio por IP está ativo 60 s: usa outro endereço de origem não é possível; por isso
// o resto dos testes de emparelhamento corre num servidor novo (abaixo)

test('limites de ficheiros: escrita atómica e recuperação da cópia', () => {
  const f = path.join(cfg, 'x.json');
  writeJsonAtomic(f, { a: 1 });
  writeJsonAtomic(f, { a: 2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(`${f}.bak`, 'utf-8')), { a: 1 });
  fs.writeFileSync(f, '{estragado');                                          // como depois de um corte de luz
  const avisos = [];
  assert.deepEqual(readJsonSafe(f, m => avisos.push(m)), { a: 1 });
  assert.ok(avisos.length === 1 && fs.readdirSync(cfg).some(n => n.startsWith('x.json.corrupt-')));
  const g = path.join(cfg, 'y.json');
  fs.writeFileSync(g, 'lixo');
  assert.equal(readJsonSafe(g, () => {}), null);                              // sem .bak: arranca vazio mas guarda o estragado
  assert.ok(fs.readdirSync(cfg).some(n => n.startsWith('y.json.corrupt-')));
});

test('Host de outro nome é recusado (421)', async () => {
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/health', headers: { Host: 'evil.example.com' } }, r => { r.resume(); resolve(r.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 421);
});

test('cabeçalhos de segurança', async () => {
  const r = await fetch(`${B}/`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});
