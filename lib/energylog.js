// Consumo medido e o que custa (tarifa bi-horária, ciclo diário).
// Só conta aparelhos que medem: não é a fatura da casa. Guarda kWh em fatias de meia hora por aparelho e
// dia local; os euros calculam-se na leitura, por isso corrigir a tarifa corrige também o histórico.
const fs = require('fs');

// Galp Plano Combina, 10,35 kVA, bi-horária, em vigor desde 2026-10-01 — preços sem IVA
const DEFAULT_TARIFF = { from: '2026-01-01', vazio: 0.1194, fora: 0.1847, fixedDay: 0.7993, vat: 23, iec: 0.001, vazioStart: 22, vazioEnd: 8 };
const LIMITS = { vazio: [0, 2], fora: [0, 2], fixedDay: [0, 20], vat: [0, 40], iec: [0, 0.1], vazioStart: [0, 23.5], vazioEnd: [0, 23.5] };
const MAX_GAP_MS = 2 * 60000;          // integração da potência: nunca preenche um buraco maior que isto
const MAX_COUNTER_GAP_MS = 2 * 36e5;   // contador visto há mais tempo: não se sabe quando foi gasto
const KEEP_DAYS = 400;

const pad = n => String(n).padStart(2, '0');
const dayOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const slotOf = d => d.getHours() * 2 + (d.getMinutes() >= 30 ? 1 : 0);

const isVazio = (hour, t) => (t.vazioStart > t.vazioEnd ? hour >= t.vazioStart || hour < t.vazioEnd : hour >= t.vazioStart && hour < t.vazioEnd);
const priceAt = (slot, t) => ((isVazio(slot / 2, t) ? t.vazio : t.fora) + t.iec) * (1 + t.vat / 100);
const tariffFor = (tariffs, day) => [...tariffs].reverse().find(t => t.from <= day) || tariffs[0];

function cleanTariff(input) {
  if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input.from)) return null;
  const out = { from: input.from };
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    const v = input[k] ?? DEFAULT_TARIFF[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) return null;
    if (k.startsWith('vazio') && k !== 'vazio' && v % 0.5) return null;
    out[k] = v;
  }
  return out;
}

class EnergyLog {
  constructor({ file = null, tariffs = null, estimates = [], now = () => new Date(), log = () => {} } = {}) {
    Object.assign(this, { file, now, log });
    this.estimates = estimates.filter(e => typeof e?.name === 'string' && Number.isFinite(e.kwh) && e.kwh >= 0);
    let saved = null;
    if (file) { try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') { log('[Energia] histórico ilegível:', err.message); fs.renameSync(file, `${file}.corrompido`); } } }
    this.days = saved?.days ?? {};        // dia -> aparelho -> { slot: kWh }
    this.counters = saved?.counters ?? {}; // aparelho -> { kwh, at }
    this.since = saved?.since ?? null;
    const list = (saved?.tariffs ?? tariffs ?? []).map(cleanTariff).filter(Boolean).sort((a, b) => a.from.localeCompare(b.from));
    this.tariffs = list.length ? list : [{ ...DEFAULT_TARIFF }];
    this.seen = {};                       // aparelho -> última leitura de potência (só em memória)
  }

  add(key, kwh, at) {
    const dev = ((this.days[dayOf(at)] ??= {})[key] ??= {});
    const s = slotOf(at);
    dev[s] = Math.round(((dev[s] || 0) + kwh) * 1e6) / 1e6;
  }

  // chamado a cada minuto com os aparelhos do servidor
  tick(devices) {
    const at = this.now(), ms = at.getTime();
    this.since ??= dayOf(at);
    for (const [key, d] of Object.entries(devices)) {
      if (d.type === 'solar' || d.virtual || d.stVirtual || d.planned || d.offline || !d.link) { delete this.seen[key]; continue; }
      const counter = Number(d.energyKwh);
      if (counter > 0) {                  // contador acumulado: a 1.ª leitura é só o ponto de partida
        const last = this.counters[key];
        if (last && counter > last.kwh && ms - last.at <= MAX_COUNTER_GAP_MS) this.add(key, counter - last.kwh, at);
        this.counters[key] = { kwh: counter, at: ms };
        delete this.seen[key];
      } else if (!this.counters[key] && typeof d.powerW === 'number') {
        const w = d.state ? Math.max(0, d.powerW) : 0;   // desligado: a última potência lida pode ser antiga
        const last = this.seen[key];
        if (last && ms - last.at <= MAX_GAP_MS && last.w > 0) this.add(key, last.w * (ms - last.at) / 3.6e9, at);
        this.seen[key] = { w, at: ms };
      }
    }
    const oldest = dayOf(new Date(ms - KEEP_DAYS * 864e5));
    Object.keys(this.days).filter(k => k < oldest).forEach(k => delete this.days[k]);
  }

  dayTotals(day) {
    const t = tariffFor(this.tariffs, day);
    const out = { day, kwh: 0, eur: 0, kwhVazio: 0, eurVazio: 0, devices: {} };
    for (const [key, slots] of Object.entries(this.days[day] ?? {})) {
      const dev = (out.devices[key] = { kwh: 0, eur: 0 });
      for (const [slot, kwh] of Object.entries(slots)) {
        const eur = kwh * priceAt(Number(slot), t);
        dev.kwh += kwh; dev.eur += eur; out.kwh += kwh; out.eur += eur;
        if (isVazio(slot / 2, t)) { out.kwhVazio += kwh; out.eurVazio += eur; }
      }
    }
    return out;
  }

  // Estimativa da casa inteira (kWh/mês indicados à mão), ao preço médio do dia: nunca se soma ao medido.
  estimate(t, monthDays) {
    if (!this.estimates.length) return null;
    let price = 0;
    for (let s = 0; s < 48; s++) price += priceAt(s, t) / 48;
    const items = this.estimates.map(e => ({ name: e.name, note: e.note ?? '', kwh: e.kwh, eur: e.kwh * price })).sort((a, b) => b.kwh - a.kwh);
    const kwh = items.reduce((n, i) => n + i.kwh, 0), fixed = t.fixedDay * (1 + t.vat / 100) * monthDays;
    return { items, price, kwh, eur: kwh * price, fixed, total: kwh * price + fixed };
  }

  summary(devices = {}) {
    const at = this.now(), today = dayOf(at), t = tariffFor(this.tariffs, today), hour = slotOf(at) / 2;
    const vazio = isVazio(hour, t);
    const names = {};
    const month = { kwh: 0, eur: 0, days: 0, fullDays: 0, fullEur: 0, devices: {} };
    Object.keys(this.days).filter(k => k.startsWith(today.slice(0, 7)) && k <= today).forEach(k => {
      const d = this.dayTotals(k);
      month.kwh += d.kwh; month.eur += d.eur; month.days++;
      if (k < today && k > this.since) { month.fullDays++; month.fullEur += d.eur; }
      for (const [key, v] of Object.entries(d.devices)) {
        const m = (month.devices[key] ??= { kwh: 0, eur: 0 });
        m.kwh += v.kwh; m.eur += v.eur;
        names[key] = devices[key]?.name ?? key;
      }
    });
    const last = [];
    for (let i = 13; i >= 0; i--) {
      const { devices: _, ...d } = this.dayTotals(dayOf(new Date(at.getFullYear(), at.getMonth(), at.getDate() - i, 12)));
      last.push(d);
    }
    const monthDays = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
    return {
      since: this.since, tariff: t, estimate: this.estimate(t, monthDays),
      period: { vazio, price: priceAt(slotOf(at), t), until: vazio ? t.vazioEnd : t.vazioStart },
      today: this.dayTotals(today), month, days: last, names,
      fixed: { day: t.fixedDay * (1 + t.vat / 100), month: t.fixedDay * (1 + t.vat / 100) * monthDays },
      // projeção só com uma semana completa de registo
      projection: month.fullDays >= 7 ? month.fullEur / month.fullDays * monthDays : null,
      measured: Object.entries(devices).filter(([k, d]) => d.type !== 'solar' && d.link && !d.virtual && !d.stVirtual && !d.planned && (this.counters[k] || typeof d.powerW === 'number')).map(([, d]) => d.name)
    };
  }

  setTariff(input) {
    const t = cleanTariff(input);
    if (!t) return false;
    this.tariffs = [...this.tariffs.filter(x => x.from !== t.from), t].sort((a, b) => a.from.localeCompare(b.from));
    this.save();
    return true;
  }

  save() {
    if (!this.file) return;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ since: this.since, tariffs: this.tariffs, counters: this.counters, days: this.days }), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (err) { this.log('[Energia] não foi possível guardar:', err.message); }
  }
}

module.exports = { EnergyLog, cleanTariff, isVazio, DEFAULT_TARIFF };
