/*
 * Energia — modelo SIMULADO (ainda não há inversor nem contador no quadro).
 * Gera perfis realistas para a Casa E (Valongo, 6,55 kWp) de forma determinística por dia,
 * para que os valores sejam coerentes entre recarregamentos. Quando houver dados reais,
 * basta substituir `simulateDay()` por leituras do inversor/contador com o mesmo formato.
 */

export const KWP = 6.55;
export const TARIFF_BUY = 0.16;   // €/kWh comprado à rede (simples)
export const TARIFF_SELL = 0.05;  // €/kWh vendido (excedente)
const STEP_MIN = 15;              // resolução do perfil diário
export const STEPS = 24 * 60 / STEP_MIN;

function rng(seed) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
const dayKey = d => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();

// Nascer/pôr do sol aproximado para o Porto (horas decimais) e fator sazonal de irradiância
function sunWindow(date) {
  const doy = Math.floor((date - new Date(date.getFullYear(), 0, 0)) / 864e5);
  const season = Math.cos(((doy - 172) / 365) * 2 * Math.PI);       // 1 no solstício de verão, -1 no de inverno
  const dayLen = 12.1 + 3.2 * season;                               // ~8,9 h (dez) … ~15,3 h (jun)
  const noon = 13.4;                                                // hora solar ≈ 13h24 (UTC+0/+1 e longitude)
  return { rise: noon - dayLen / 2, set: noon + dayLen / 2, irr: 0.62 + 0.30 * (season + 1) / 2 };
}

// Fator de nebulosidade a partir do tipo de tempo IPMA (ou aleatório determinístico)
export function cloudFactor(ipmaType, r) {
  if (ipmaType == null) return 0.35 + 0.65 * Math.pow(r(), 0.6);
  if (ipmaType === 1) return 1;
  if ([2, 3, 25].includes(ipmaType)) return 0.75;
  if ([4, 5, 24, 27].includes(ipmaType)) return 0.45;
  if (ipmaType >= 6 && ipmaType <= 15) return 0.25;
  if ([16, 17, 26].includes(ipmaType)) return 0.4;
  return 0.3;
}

/**
 * Perfil de um dia em passos de 15 min. Potências em W.
 * { solar[], base[], aqs[], ev[], load[], imp[], exp[], totals{…} }
 */
export function simulateDay(date, { ipmaType = null } = {}) {
  const r = rng(dayKey(date) * 7919);
  const { rise, set, irr } = sunWindow(date);
  const clouds = cloudFactor(ipmaType, r);
  const evDay = r() < 0.55;                         // o EQE carrega ~4 noites por semana
  const evStart = 20.5 + r() * 1.5;
  const evKwh = 14 + r() * 16;                      // 14–30 kWh por sessão
  const evPower = 7400;
  const evEnd = evStart + evKwh * 1000 / evPower;
  const P = { solar: [], base: [], aqs: [], ev: [], load: [], imp: [], exp: [] };

  for (let i = 0; i < STEPS; i++) {
    const h = (i * STEP_MIN) / 60 + STEP_MIN / 120;
    // Solar: sino suavizado entre nascer e pôr do sol, com pequenas nuvens
    let solar = 0;
    if (h > rise && h < set) {
      const x = (h - rise) / (set - rise);
      const bell = Math.pow(Math.sin(Math.PI * x), 1.35);
      const flicker = clouds < 0.95 ? 1 - (1 - clouds) * 0.35 * r() : 1;
      solar = KWP * 1000 * 0.80 * irr * clouds * bell * flicker;
    }
    // Consumo base: noite baixa, pico de manhã e ao jantar, frigorífico/standby sempre
    let base = 190 + 60 * r();
    if (h >= 7 && h < 9) base += 450 + 250 * r();
    if (h >= 12.5 && h < 14) base += 350 * r();
    if (h >= 19 && h < 22.5) base += 700 + 450 * r();
    if (h >= 22.5 || h < 1) base += 220 * r();
    // Bomba de calor AQS (Ecoforest): reforço com sol ao meio-dia + manutenção de manhã
    const aqs = (h >= 12 && h < 14.5) || (h >= 6 && h < 6.75) ? 520 + 60 * r() : 0;
    // Wallbox: sessão noturna (pode passar a meia-noite → fica no dia seguinte, ignorado)
    const ev = evDay && h >= evStart && h < Math.min(evEnd, 24) ? evPower : 0;
    const load = base + aqs + ev;
    P.solar.push(solar);
    P.base.push(base);
    P.aqs.push(aqs);
    P.ev.push(ev);
    P.load.push(load);
    P.imp.push(Math.max(0, load - solar));
    P.exp.push(Math.max(0, solar - load));
  }
  const kwh = arr => arr.reduce((a, w) => a + w, 0) * (STEP_MIN / 60) / 1000;
  const t = {
    solar: kwh(P.solar), load: kwh(P.load), base: kwh(P.base), aqs: kwh(P.aqs), ev: kwh(P.ev),
    imp: kwh(P.imp), exp: kwh(P.exp)
  };
  t.self = t.solar - t.exp;                                   // solar consumido em casa
  t.selfPct = t.solar > 0 ? (t.self / t.solar) * 100 : 0;     // autoconsumo
  t.autoPct = t.load > 0 ? (t.self / t.load) * 100 : 0;      // autossuficiência
  t.saved = t.self * TARIFF_BUY + t.exp * TARIFF_SELL;        // € poupados/ganhos
  t.cost = t.imp * TARIFF_BUY;
  P.totals = t;
  P.rise = rise;
  P.set = set;
  P.clouds = clouds;
  return P;
}

// Valores "agora" + acumulados até agora (para o dia corrente)
export function nowSnapshot(profile, date = new Date()) {
  const idx = Math.min(STEPS - 1, Math.floor((date.getHours() * 60 + date.getMinutes()) / STEP_MIN));
  const upto = arr => arr.slice(0, idx + 1).reduce((a, w) => a + w, 0) * (STEP_MIN / 60) / 1000;
  return {
    idx,
    solarW: profile.solar[idx], loadW: profile.load[idx], baseW: profile.base[idx],
    aqsW: profile.aqs[idx], evW: profile.ev[idx], impW: profile.imp[idx], expW: profile.exp[idx],
    solarKwh: upto(profile.solar), loadKwh: upto(profile.load), impKwh: upto(profile.imp), expKwh: upto(profile.exp)
  };
}

// Totais dos últimos N dias (para os gráficos de 7 dias / mês)
export function history(days, end = new Date()) {
  const out = [];
  for (let k = days - 1; k >= 0; k--) {
    const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - k, 12);
    out.push({ date: d, ...simulateDay(d).totals });
  }
  return out;
}
