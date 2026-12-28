const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StSessionLog } = require('../lib/stsessions');

test('SmartThings: regista quanto durou a sessão, uma só vez, mesmo com reinícios', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
  const sessionPath = path.join(dir, 'session.json');
  fs.writeFileSync(sessionPath, '{}');
  const login = fs.statSync(sessionPath).mtimeMs;
  let now = login, result = { ok: true };
  const make = () => new StSessionLog({ stweb: { sessionPath }, logPath: path.join(dir, 'a.log'), statePath: path.join(dir, 's.json'), now: () => now, probe: async () => result });
  await make().check();
  now = login + 5 * 3600e3; await make().check();
  now = login + 6 * 3600e3; result = { expired: true }; await make().check(); await make().check();
  const log = fs.readFileSync(path.join(dir, 'a.log'), 'utf-8');
  assert.equal(log.match(/novo início/g).length, 1);
  assert.equal(log.match(/EXPIRADA/g).length, 1);
  assert.match(log, /no máximo 6\.0 h .*5\.0 h após/);
});
