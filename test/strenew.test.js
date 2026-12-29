const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { StRenewer, blockedReason, afterAttempt } = require('../lib/strenew');

const H = 3600e3;

test('renovação: 1 por hora, 4 por dia, parada depois de captcha ou 2FA', () => {
  let s = {};
  assert.equal(blockedReason(s, 0, 1), null);
  s = afterAttempt(s, 0, 1, 1);
  assert.equal(blockedReason(s, H / 2, 1), 'espera');
  for (const t of [1, 2, 3]) { assert.equal(blockedReason(s, t * H, 1), null); s = afterAttempt(s, t * H, 1, 1); }
  assert.equal(blockedReason(s, 10 * H, 1), 'espera');
  assert.equal(blockedReason(s, 30 * H, 1), null);
  s = afterAttempt({}, 0, 1, 2);
  assert.equal(blockedReason(s, 100 * H, 1), 'precisa');
  assert.equal(blockedReason(s, 100 * H, 2), null);          // entraste à mão: sessão nova
  assert.deepEqual(afterAttempt({}, 0, 1, 3), {});           // sem ecrã não conta como tentativa
});

test('renovação: só com a sessão expirada, e um reinício não repete a tentativa', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
  const stweb = Object.assign(new EventEmitter(), { expired: false, sessionPath: path.join(dir, 's.json'), restarts: 0, restart() { this.restarts++; } });
  fs.writeFileSync(stweb.sessionPath, '{}');
  let runs = 0;
  let code = 1;
  const make = () => new StRenewer({ stweb, script: 'x', statePath: path.join(dir, 'r.json'), log() {}, run: async () => { runs++; return { code, msg: '' }; }, now: () => 5 * H });
  await make().check();
  assert.equal(runs, 0);
  stweb.expired = true;
  await make().check();
  await make().check();
  assert.equal(runs, 1);
  fs.rmSync(path.join(dir, 'r.json'));
  code = 0;
  const ok = make();
  await ok.check();
  assert.equal(stweb.restarts, 1);
  assert.equal(ok.status, null);
});
