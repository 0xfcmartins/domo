'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { backupConfig, dayStamp } = require('../lib/backup');

test('cópia diária: copia a config sem o perfil do Chrome e mantém só 7 dias', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'domo-bk-'));
  fs.writeFileSync(path.join(dir, 'local.json'), '{"a":1}');
  fs.writeFileSync(path.join(dir, 'auth.json'), '{"pin":"1"}');
  fs.mkdirSync(path.join(dir, 'st-profile'));
  fs.writeFileSync(path.join(dir, 'st-profile', 'big.bin'), 'x');
  for (let d = 1; d <= 9; d++) {                       // 9 dias seguidos
    backupConfig(dir, { now: new Date(2026, 11, d, 12) });
  }
  const days = fs.readdirSync(path.join(dir, 'backups')).sort();
  assert.strictEqual(days.length, 7);
  assert.strictEqual(days[0], '2026-12-03');
  const last = path.join(dir, 'backups', '2026-12-09');
  assert.deepStrictEqual(fs.readdirSync(last).sort(), ['auth.json', 'local.json']);
  assert.strictEqual((fs.statSync(path.join(last, 'auth.json')).mode & 0o777), 0o600);
  assert.strictEqual(dayStamp(new Date(2026, 0, 5)), '2026-01-05');
});

test('cópia diária: não repete no mesmo dia e não rebenta com pasta inexistente', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'domo-bk-'));
  fs.writeFileSync(path.join(dir, 'a.json'), '1');
  const now = new Date(2026, 5, 1, 9);
  backupConfig(dir, { now });
  fs.writeFileSync(path.join(dir, 'a.json'), '2');
  backupConfig(dir, { now });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'backups', '2026-06-01', 'a.json'), 'utf8'), '1');
  assert.strictEqual(backupConfig('/nao/existe/mesmo', {}), null);
});
