const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EnergyLog, isVazio, DEFAULT_TARIFF } = require('../lib/energylog');

const clock = start => { let t = new Date(start).getTime(); const now = () => new Date(t); now.add = min => { t += min * 60000; }; return now; };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} != ${b}`);
const tv = extra => ({ tv: { name: 'TV', type: 'tv', link: 'smartthings', state: true, powerW: 600, energyKwh: 0, ...extra } });
const washer = kwh => ({ w: { name: 'Lavar', type: 'washer', link: 'smartthings', state: false, powerW: 0, energyKwh: kwh } });

test('vazio do ciclo diário: das 22h às 08h', () => {
  assert.deepStrictEqual([7.5, 8, 21.5, 22, 0].map(h => isVazio(h, DEFAULT_TARIFF)), [true, false, false, true, true]);
});

test('contador: a primeira leitura não conta, reposição não desconta, custo com IVA e por período', () => {
  const now = clock('2026-12-28T12:00:00');
  const log = new EnergyLog({ now });
  log.tick(washer(10.6));
  assert.strictEqual(log.summary().today.kwh, 0);
  now.add(10); log.tick(washer(11.6));
  near(log.summary().today.eur, (0.1847 + 0.001) * 1.23);
  now.add(10); log.tick(washer(0.2));          // contador reposto
  now.add(10); log.tick(washer(0.7));
  near(log.summary().today.kwh, 1.5);
  now.add(600); log.tick(washer(5));           // buraco de 10 h: novo ponto de partida
  near(log.summary().today.kwh, 1.5);
});

test('potência: integra só ligado, sem preencher buracos, ignora offline e virtuais', () => {
  const now = clock('2026-12-28T23:00:00');
  const log = new EnergyLog({ now });
  log.tick(tv()); now.add(1); log.tick(tv());
  near(log.summary().today.kwhVazio, 0.01);
  now.add(30); log.tick(tv());                                  // buraco
  now.add(1); log.tick(tv({ state: false })); now.add(1); log.tick(tv({ state: false }));
  near(log.summary().today.kwh, 0.02);
  now.add(1); log.tick(tv({ offline: true })); now.add(1); log.tick(tv({ virtual: true }));
  near(log.summary().today.kwh, 0.02);
});

test('persiste entre arranques e a tarifa nova só vale a partir da data', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'domo-e-')), 'h.json');
  const now = clock('2026-12-28T12:00:00');
  const a = new EnergyLog({ file, now });
  a.tick(washer(1)); now.add(5); a.tick(washer(2)); a.save();
  const b = new EnergyLog({ file, now });
  now.add(5); b.tick(washer(2.5));
  near(b.summary().today.kwh, 1.5);
  const before = b.summary().today.eur;
  assert.ok(b.setTariff({ ...DEFAULT_TARIFF, from: '2027-01-01', fora: 0.5 }));
  near(b.summary().today.eur, before);
  assert.ok(!b.setTariff({ ...DEFAULT_TARIFF, from: 'ontem' }));
  assert.ok(!b.setTariff({ ...DEFAULT_TARIFF, fora: -1 }));
});

test('estimativa da casa: preço médio do dia, à parte do medido', () => {
  const log = new EnergyLog({ estimates: [{ name: 'PC', kwh: 73 }, { name: 'mau' }] });
  const c = log.summary({});
  const t = c.tariff, avg = (10 * (t.vazio + t.iec) + 14 * (t.fora + t.iec)) / 24 * (1 + t.vat / 100);
  assert.equal(c.estimate.items.length, 1);
  assert.ok(Math.abs(c.estimate.eur - 73 * avg) < 1e-9);
  assert.equal(c.month.eur, 0);
  assert.equal(new EnergyLog().summary({}).estimate, null);
});
