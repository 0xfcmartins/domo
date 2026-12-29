// /admin — painel de controlo da Casa E (PC). Sem 3D: estado ao vivo por SSE, controlo dos
// dispositivos, ligação ao Home Assistant, energia e animais (simulados até haver dados reais).
import './auth.js';
import { simulateDay, nowSnapshot, history as energyHistory, KWP, TARIFF_BUY } from './energy.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let store = null;
let entities = [];
let haCfg = { types: [], floors: [], local: { map: {}, imported: {}, overrides: {} } };
let status = null;

const TYPE_PT = { light: 'Luz', switch: 'Tomada', blind: 'Estore/portão', curtain: 'Cortina', lock: 'Fechadura', charger: 'Carregador', heater: 'Água quente', camera: 'Câmara', vacuum: 'Aspirador', hub: 'Hub/sensor', solar: 'Solar', ac: 'AC', tv: 'TV', laundry: 'Máquina da roupa' };
const FLOOR_PT = { 1: 'R/C', 2: 'Piso 2', 3: 'Piso 3', roof: 'Cobertura' };
const READONLY = new Set(['camera', 'hub', 'solar', 'laundry']);
const LAUNDRY_PT = { idle: 'Parada', washing: 'A lavar', drying: 'A secar', running: 'A trabalhar', paused: 'Em pausa', done: 'Roupa pronta' };
const kw = w => `${(w / 1000).toFixed(2).replace('.', ',')} kW`;
const kwh = v => `${v.toFixed(1).replace('.', ',')} kWh`;
const eur = v => `${v.toFixed(2).replace('.', ',')} €`;

// ---------------------------------------------------------------- utilitários
let toastT = 0;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', err);
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}
async function api(path, body) {
  const pin = { 'x-admin-pin': sessionStorage.getItem('adminPin') || '' };
  const opt = body === undefined ? { headers: pin } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...pin },
    body: JSON.stringify(body)
  };
  const r = await fetch(path, opt);
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { $('#pin-bar').hidden = false; throw new Error('PIN em falta ou errado'); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const run = (p, okMsg) => p.then(j => { if (okMsg) toast(okMsg); return j; }).catch(e => { toast(e.message, true); throw e; });

function stateText(d) {
  if (d.planned) return 'Planeado';
  if (!d.link) return 'Sem ligação';
  if (d.offline) return 'Offline';
  switch (d.type) {
    case 'blind': case 'curtain': return d.state ? 'Aberto' : 'Fechado';
    case 'lock': return d.state ? 'Trancada' : 'Destrancada';
    case 'charger': return d.state ? `A carregar · ${kw(d.powerW || 0)}` : 'Parado';
    case 'heater': return `${(d.tempC ?? 0).toFixed(1)} °C · ${d.state ? 'ligada' : 'desligada'}`;
    case 'camera': return d.state ? 'Movimento' : 'Sem movimento';
    case 'vacuum': return d.state ? 'A aspirar' : 'Na base';
    case 'solar': return kw(d.genW || 0);
    case 'hub': return 'Online';
    case 'tv': return d.state ? `Ligada${d.media ? ` · ${d.media}` : ''}` : 'Desligada';
    case 'laundry': return `${LAUNDRY_PT[d.phase] || (d.state ? 'A trabalhar' : 'Parada')}${d.phaseSince && d.phase !== 'idle' ? ` · ${new Date(d.phaseSince).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}` : ''}`;
    default: return d.state ? 'Ligado' : 'Desligado';
  }
}
const ACTION = {
  blind: d => (d.state ? 'Fechar' : 'Abrir'), curtain: d => (d.state ? 'Fechar' : 'Abrir'),
  lock: d => (d.state ? 'Destrancar' : 'Trancar'), charger: d => (d.state ? 'Pausar' : 'Retomar'),
  vacuum: d => (d.state ? 'Para a base' : 'Aspirar'), laundry: d => (d.phase === 'paused' ? 'Retomar' : ['idle', 'done'].includes(d.phase) ? 'Iniciar' : 'Pausar')
};
const canControl = d => !d.planned && !d.offline && (!READONLY.has(d.type) || d.type === 'laundry') && d.readOnly === false;
async function command(key) {
  const d = store.devices[key];
  if (!canControl(d)) return;
  if (d.hold && !confirmHold(key)) return;
  await run(fetch(`/api/device/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: !d.state }) })
    .then(async r => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || 'o comando não chegou ao dispositivo'); }), `${d.name}: pedido enviado`);
}
// porta/portão: segundo clique em 3 s confirma (sem diálogos do browser)
const armed = new Map();
function confirmHold(key) {
  if (armed.get(key) > Date.now()) { armed.delete(key); return true; }
  armed.set(key, Date.now() + 3000);
  toast(`Clica outra vez para confirmar (${store.devices[key].name})`);
  render();
  return false;
}
function ctlButton(key, d, cls = 'btn small') {
  if (!canControl(d)) return `<span class="state ${d.offline ? 'off-line' : ''}">—</span>`;
  const label = armed.get(key) > Date.now() ? 'Confirmar' : (ACTION[d.type]?.(d) ?? (d.state ? 'Desligar' : 'Ligar'));
  return `<button class="${cls} ${d.state && !ACTION[d.type] ? 'on' : ''}" data-cmd="${key}">${label}</button>`;
}

// ---------------------------------------------------------------- navegação
let view = location.hash.slice(1) || 'overview';
function show(v) {
  view = v;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  document.querySelectorAll('.view').forEach(s => { s.hidden = s.id !== `v-${v}`; });
  window.history.replaceState(null, '', `#${v}`);
  if (v === 'ha') loadEntities();
  if (v === 'log') loadLog();
  // o 3D só carrega (e só gasta GPU) enquanto esta vista está aberta
  const frame = $('#position-frame');
  if (v === 'position') { if (!frame.getAttribute('src')) frame.src = '/?posicionar=1'; }
  else frame.removeAttribute('src');
  document.body.classList.toggle('positioning', v === 'position');
  if (v === 'st') { loadHooks(); loadStWeb(); }
  if (v === 'energy') renderEnergy();
  render();
}
$('#nav').addEventListener('click', e => { const b = e.target.closest('button'); if (b) show(b.dataset.view); });
document.addEventListener('click', e => {
  const c = e.target.closest('[data-cmd]');
  if (c) command(c.dataset.cmd);
});

// ---------------------------------------------------------------- estado ao vivo
function connect() {
  const ev = new EventSource('/api/events');
  ev.onmessage = m => {
    store = JSON.parse(m.data);
    $('#conn').className = 'pill ok';
    $('#conn').textContent = 'ao vivo';
    render();
  };
  ev.onerror = () => { $('#conn').className = 'pill err'; $('#conn').textContent = 'sem ligação ao servidor'; };
}
async function loadStatus() {
  try { status = await api('/api/admin/status'); } catch { status = null; }
  if (status?.pinRequired && !sessionStorage.getItem('adminPin')) $('#pin-bar').hidden = false;
  try { haCfg = await api('/api/admin/config'); } catch { /* servidor antigo */ }
  render();
}
$('#pin-save').onclick = () => { sessionStorage.setItem('adminPin', $('#pin').value); $('#pin-bar').hidden = true; toast('PIN guardado nesta sessão'); };

// ---------------------------------------------------------------- quick (igual ao tablet: settings.quickKeys ou "quick")
function quickKeys() {
  const s = store?.settings;
  if (Array.isArray(s?.quickKeys)) return s.quickKeys.filter(k => store.devices[k] && !store.devices[k].planned);
  return Object.entries(store.devices).filter(([, d]) => d.quick && !d.planned).map(([k]) => k);
}
async function toggleQuick(key) {
  const list = quickKeys();
  const had = list.includes(key);
  if (!had && list.length >= 6) return toast('O acesso rápido tem no máximo 6 cartões', true);
  await run(api('/api/settings', { quickKeys: had ? list.filter(k => k !== key) : [...list, key] }), had ? 'Retirado do acesso rápido' : 'Adicionado ao acesso rápido');
}

// ---------------------------------------------------------------- render
function render() {
  if (!store) return;
  if (view === 'overview') renderOverview();
  if (view === 'devices') renderDevices();
  if (view === 'ha') renderHa();
  if (view === 'settings') { renderSettings(); renderPairing(); }
  if (view === 'pets') renderPets();
}

// energia simulada só com ?sim=1 (até haver inversor/contador no HA); sem isso mostra só medições reais
const SIM = new URLSearchParams(location.search).get('sim') === '1';
function energyNow() {
  const real = Object.values(store?.devices || {}).filter(d => !d.planned && d.link && !d.offline);
  const solar = real.filter(d => d.type === 'solar').reduce((a, d) => a + (d.genW || 0), 0);
  const load = real.filter(d => d.type !== 'solar').reduce((a, d) => a + (d.powerW || 0), 0);
  return { solarW: solar, loadW: load, hasSolar: real.some(d => d.type === 'solar'), hasLoad: real.some(d => d.type !== 'solar' && d.powerW != null) };
}
const LINK_TAG = { ha: '<span class="tag ha">HA</span>', smartthings: '<span class="tag">SmartThings</span>', gancho: '<span class="tag">rotinas · leitura</span>' };
function energyToday() {
  const prof = simulateDay(new Date(), { ipmaType: weather?.days?.[0]?.type ?? null });
  return { prof, now: nowSnapshot(prof) };
}

function renderOverview() {
  $('#ov-date').textContent = new Date().toLocaleDateString('pt-PT', { weekday: 'long', day: 'numeric', month: 'long' });
  const devs = Object.values(store.devices);
  const real = devs.filter(d => !d.planned);
  const off = real.filter(d => d.offline && d.link);
  const on = real.filter(d => d.state && !d.offline && !READONLY.has(d.type));
  const ha = store.ha || status?.ha;
  const haPill = !ha?.configured ? '<span class="pill warn">por configurar</span>' : ha.connected ? '<span class="pill ok">ligado</span>' : '<span class="pill err">desligado</span>';
  const now = SIM ? energyToday().now : energyNow();
  const c = store.climate;
  $('#ov-kpis').innerHTML = `
    <div class="kpi"><small>Dispositivos</small><b>${real.length}</b><div class="sub">${devs.length - real.length} planeados</div></div>
    <div class="kpi"><small>Ligados agora</small><b>${on.length}</b><div class="sub">${off.length} offline</div></div>
    <div class="kpi"><small>Interior</small><b>${c.indoorTemp == null ? '—' : `${c.indoorTemp.toFixed(1)}°`}</b><div class="sub">${c.indoorTemp == null ? 'sem sensor' : `${c.humidity ?? '—'}% HR`}</div></div>
    <div class="kpi"><small>Solar / casa</small><b>${SIM || now.hasSolar ? kw(now.solarW) : '—'}</b><div class="sub">${SIM ? `consumo ${kw(now.loadW)} · simulado` : now.hasLoad ? `medido ${kw(now.loadW)}` : 'sem medições'}</div></div>
    <div class="kpi"><small>Home Assistant</small><b style="font-size:1rem">${haPill}</b><div class="sub">${ha?.entities ?? 0} entidades · ${Object.keys(haCfg.local.map).length} ligadas</div></div>`;
  $('#ov-quick').innerHTML = quickKeys().map(k => {
    const d = store.devices[k];
    return `<div class="ctl ${d.state && !d.offline ? 'on' : ''}"><b>${esc(d.short || d.name)}</b><small>${esc(stateText(d))}</small>${ctlButton(k, d)}</div>`;
  }).join('') || '<p class="muted">Sem cartões. Escolhe-os em Dispositivos.</p>';
  const alerts = [];
  off.forEach(d => alerts.push(`<li><span class="pill warn">offline</span> ${esc(d.name)}<small>${esc(d.room || '')}</small></li>`));
  const unlinked = real.filter(d => !d.link);
  if (unlinked.length) alerts.push(`<li><span class="pill warn">sem ligação</span> ${unlinked.length} dispositivo${unlinked.length === 1 ? '' : 's'}: ${esc(unlinked.map(d => d.short || d.name).join(', '))}<small>ligar em Dispositivos / SmartThings</small></li>`);
  if (ha && ha.configured && !ha.connected) alerts.unshift(`<li><span class="pill err">HA</span> sem ligação: ${esc(ha.lastError || '')}</li>`);
  if (!ha?.configured) alerts.unshift('<li><span class="pill warn">HA</span> Home Assistant por configurar (ver separador)</li>');
  const unlocked = devs.find(d => d.type === 'lock' && !d.state && !d.offline && !d.planned);
  if (unlocked) alerts.unshift(`<li><span class="pill warn">porta</span> ${esc(unlocked.name)} destrancada</li>`);
  $('#ov-alerts').innerHTML = alerts.join('') || '<li class="muted">Tudo em ordem.</li>';
  if (!SIM) {
    $('#ov-energy').innerHTML = '<p class="muted">Sem dados de energia. Liga o inversor Fox-ESS e/ou um contador ao Home Assistant; <a href="?sim=1#overview">ver simulação</a>.</p>';
    return;
  }
  const t = energyToday().prof.totals;
  $('#ov-energy').innerHTML = `
    ${bar('Solar', t.solar, Math.max(t.solar, t.load), 'var(--lime)')}
    ${bar('Consumo', t.load, Math.max(t.solar, t.load), '#e8e1d6')}
    ${bar('Rede', t.imp, Math.max(t.solar, t.load), 'var(--amber)')}
    <p class="muted small">Autoconsumo ${t.selfPct.toFixed(0)}% · poupança ${eur(t.saved)} · custo ${eur(t.cost)}</p>`;
}
const bar = (label, v, max, color) => `<div class="bar-row"><span>${label}</span><div class="bar"><i style="width:${max ? (v / max) * 100 : 0}%;background:${color}"></i></div><span>${kwh(v)}</span></div>`;

let devFloor = '';
$('#dev-floor').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  devFloor = b.dataset.f;
  $('#dev-floor').querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
  renderDevices();
});
$('#dev-q').addEventListener('input', () => renderDevices());
function entityOptions(selected, key) {
  const used = new Map(Object.entries(haCfg.local.map).map(([k, m]) => [m.entity, k]));
  const opts = entities.filter(e => !used.has(e.entity_id) || used.get(e.entity_id) === key);
  if (selected && !opts.some(e => e.entity_id === selected)) opts.unshift({ entity_id: selected, name: selected });
  return `<option value="">— sem ligação —</option>${opts.map(e => `<option value="${esc(e.entity_id)}" ${e.entity_id === selected ? 'selected' : ''}>${esc(e.name)} · ${esc(e.entity_id)}</option>`).join('')}`;
}
function renderDevices() {
  if (document.activeElement?.closest?.('#dev-table')) return;   // não refazer a tabela enquanto se escolhe
  const q = $('#dev-q').value.trim().toLowerCase();
  const quick = quickKeys();
  const rows = Object.entries(store.devices)
    .filter(([k, d]) => (!devFloor || d.floor === devFloor) && (!q || `${k} ${d.name} ${d.room || ''}`.toLowerCase().includes(q)));
  const byFloor = {};
  rows.forEach(r => (byFloor[r[1].floor] ||= []).push(r));
  const imported = haCfg.local.imported || {};
  let html = '<thead><tr><th>Dispositivo</th><th>Tipo</th><th>Ligação</th><th>Estado</th><th>Controlo</th><th>Entidade Home Assistant</th><th>Planeado</th><th>No tablet</th><th>Acesso rápido</th><th></th></tr></thead><tbody>';
  ['1', '2', '3', 'roof'].filter(f => byFloor[f]).forEach(f => {
    html += `<tr class="group"><td colspan="9">${FLOOR_PT[f]}</td></tr>`;
    byFloor[f].forEach(([k, d]) => {
      const ent = haCfg.local.map[k]?.entity || '';
      html += `<tr>
        <td class="name"><b>${esc(d.name)}</b><small>${esc(d.room || '')} · ${esc(k)}</small></td>
        <td>${TYPE_PT[d.type] || d.type}${imported[k] ? ' <span class="tag ha">HA</span>' : ''}</td>
        <td>${d.planned ? '<span class="muted small">planeado</span>' : LINK_TAG[d.link] || '<span class="pill warn">sem ligação</span>'}${d.virtual ? ' <span class="tag sim">virtual</span>' : ''}</td>
        <td class="state ${d.state && !d.offline && !d.planned && d.link ? 'on' : ''} ${d.offline || (!d.link && !d.planned) ? 'off-line' : ''}">${esc(stateText(d))}</td>
        <td>${ctlButton(k, d)}</td>
        <td><select data-map="${k}" ${!entities.length && !ent ? 'disabled title="Sem entidades: configura o Home Assistant"' : ''}>${entityOptions(ent, k)}</select></td>
        <td><button class="switch ${d.planned ? 'on' : ''}" data-planned="${k}" aria-label="Planeado"></button></td>
        <td><button class="switch ${d.onTablet === false ? '' : 'on'}" data-tablet="${k}" aria-label="Mostrar no tablet"></button></td>
        <td><button class="switch ${quick.includes(k) ? 'on' : ''}" data-quick="${k}" ${d.planned ? 'disabled' : ''} aria-label="Acesso rápido"></button></td>
        <td>${imported[k] ? `<button class="btn small" data-remove="${k}">Remover</button>` : ''}</td>
      </tr>`;
    });
  });
  $('#dev-table').innerHTML = html + '</tbody>';
}
$('#dev-table').addEventListener('change', e => {
  const s = e.target.closest('[data-map]');
  if (!s) return;
  const key = s.dataset.map;
  run(api('/api/admin/map', { key, entity: s.value || null }), s.value ? `${key} ligado a ${s.value}` : `${key} sem ligação ao HA`)
    .then(j => { haCfg.local = j.local; s.blur(); renderDevices(); }).catch(() => {});
});
$('#dev-table').addEventListener('click', e => {
  const p = e.target.closest('[data-planned]');
  if (p) {
    const k = p.dataset.planned;
    run(api('/api/admin/device', { key: k, planned: !store.devices[k].planned }), 'Guardado').then(j => { haCfg.local = j.local; }).catch(() => {});
  }
  const tb = e.target.closest('[data-tablet]');
  if (tb) {
    const k = tb.dataset.tablet;
    run(api('/api/admin/device', { key: k, hideTablet: store.devices[k].onTablet !== false }), 'Guardado').then(j => { haCfg.local = j.local; }).catch(() => {});
  }
  const qb = e.target.closest('[data-quick]');
  if (qb && !qb.disabled) toggleQuick(qb.dataset.quick).catch(() => {});
  const rm = e.target.closest('[data-remove]');
  if (rm) {
    if (rm.dataset.armed !== '1') { rm.dataset.armed = '1'; rm.textContent = 'Confirmar'; return; }
    run(api('/api/admin/remove', { key: rm.dataset.remove }), 'Removido').then(j => { haCfg.local = j.local; }).catch(() => {});
  }
});

// ---------------------------------------------------------------- energia (simulada)
async function loadTariff() {
  const { tariffs } = await api('/api/admin/tariff');
  const t = tariffs.at(-1), f = $('#tariff-form');
  for (const k of ['vazio', 'fora', 'fixedDay', 'vat', 'vazioStart', 'vazioEnd']) f.elements[k].value = t[k];
  f.elements.from.value = new Date().toLocaleDateString('sv-SE');
  $('#tariff-now').textContent = `Em vigor: desde ${t.from} (${tariffs.length} ${tariffs.length === 1 ? 'tarifa' : 'tarifas'} no histórico)`;
}
$('#tariff-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target.elements, body = { from: f.from.value };
  for (const k of ['vazio', 'fora', 'fixedDay', 'vat', 'vazioStart', 'vazioEnd']) body[k] = Number(f[k].value);
  try { await api('/api/admin/tariff', body); await loadTariff(); $('#tariff-now').textContent += ' · guardada'; }
  catch (err) { $('#tariff-now').textContent = `Não guardou: ${err.message}`; }
});
function renderEnergy() {
  document.querySelectorAll('#v-energy .card:not(#tariff-card), #v-energy .grid2').forEach(el => { el.hidden = !SIM; });
  loadTariff().catch(err => { $('#tariff-now').textContent = err.message; });
  if (!SIM) {
    const n = energyNow();
    $('#en-kpis').innerHTML = `
      <div class="kpi"><small>Solar agora</small><b>${n.hasSolar ? kw(n.solarW) : '—'}</b><div class="sub">${n.hasSolar ? 'medido' : 'sem inversor ligado'}</div></div>
      <div class="kpi"><small>Consumo medido</small><b>${n.hasLoad ? kw(n.loadW) : '—'}</b><div class="sub">soma dos aparelhos com medição</div></div>
      <div class="kpi" style="grid-column:span 2"><small>Histórico</small><b style="font-size:1rem">Sem dados</b><div class="sub">liga o Fox-ESS (Modbus) e um contador ao HA · <a href="?sim=1#energy">ver simulação</a></div></div>`;
    return;
  }
  const { prof, now } = energyToday();
  const t = prof.totals;
  $('#en-kpis').innerHTML = `
    <div class="kpi"><small>Solar hoje</small><b>${kwh(t.solar)}</b><div class="sub">${KWP} kWp · agora ${kw(now.solarW)}</div></div>
    <div class="kpi"><small>Consumo hoje</small><b>${kwh(t.load)}</b><div class="sub">agora ${kw(now.loadW)}</div></div>
    <div class="kpi"><small>Comprado à rede</small><b>${kwh(t.imp)}</b><div class="sub">${eur(t.cost)} a ${TARIFF_BUY.toFixed(2).replace('.', ',')} €/kWh</div></div>
    <div class="kpi"><small>Vendido</small><b>${kwh(t.exp)}</b><div class="sub">excedente solar</div></div>
    <div class="kpi"><small>Autossuficiência</small><b>${t.autoPct.toFixed(0)}%</b><div class="sub">autoconsumo ${t.selfPct.toFixed(0)}%</div></div>`;
  // dia: áreas solar / consumo / carro
  const W = 960, H = 240, n = prof.solar.length;
  const max = Math.max(...prof.solar, ...prof.load) * 1.08 || 1;
  const x = i => (i / (n - 1)) * W;
  const y = v => H - 18 - (v / max) * (H - 30);
  const area = arr => `M0 ${H - 18} ${arr.map((v, i) => `L${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')} L${W} ${H - 18} Z`;
  const line = arr => arr.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const hours = [0, 6, 12, 18, 24].map(h => `<text x="${(h / 24) * W}" y="${H - 2}" fill="rgba(247,245,242,.4)" font-size="11" text-anchor="${h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}">${String(h).padStart(2, '0')}:00</text>`).join('');
  $('#en-day').innerHTML = `
    <path d="${area(prof.solar)}" fill="rgba(191,229,154,.28)" stroke="#bfe59a" stroke-width="1.5"/>
    <path d="${area(prof.ev)}" fill="rgba(158,216,240,.25)"/>
    <path d="${line(prof.load)}" fill="none" stroke="#e8e1d6" stroke-width="1.6"/>
    <line x1="${x(now.idx)}" x2="${x(now.idx)}" y1="6" y2="${H - 18}" stroke="#f1c87a" stroke-dasharray="3 3"/>
    ${hours}`;
  // 7 dias
  const h7 = energyHistory(7);
  const m7 = Math.max(...h7.map(d => Math.max(d.solar, d.load))) || 1;
  const bw = 460 / 7;
  $('#en-week').innerHTML = h7.map((d, i) => {
    const hs = (d.solar / m7) * 160, hl = (d.load / m7) * 160;
    const dl = d.date.toLocaleDateString('pt-PT', { weekday: 'short' }).replace('.', '');
    return `<rect x="${i * bw + 8}" y="${176 - hs}" width="${bw / 2 - 9}" height="${hs}" rx="3" fill="#bfe59a"/>
      <rect x="${i * bw + bw / 2 + 1}" y="${176 - hl}" width="${bw / 2 - 9}" height="${hl}" rx="3" fill="#e8e1d6"/>
      <text x="${i * bw + bw / 2}" y="194" fill="rgba(247,245,242,.5)" font-size="11" text-anchor="middle">${dl}</text>`;
  }).join('');
  const split = [['Casa (base)', t.base, '#e8e1d6'], ['Água quente', t.aqs, 'var(--amber)'], ['Carro (EQE)', t.ev, 'var(--ice)']];
  const mx = Math.max(...split.map(s => s[1])) || 1;
  $('#en-split').innerHTML = split.map(([l, v, c]) => bar(l, v, mx, c)).join('') + `<p class="muted small">Solar consumido em casa: ${kwh(t.self)} · poupança ${eur(t.saved)}</p>`;
}

// ---------------------------------------------------------------- animais (simulado)
const PETS = [
  { name: 'Lucky', species: 'Cão', breed: 'Spitz alemão médio, dourado', where: 'Jardim (sempre)', color: '#e2ad5c', icon: '🐕' },
  { name: 'Vicky', species: 'Cão', breed: 'Spitz anão, preto', where: 'Pela casa', color: '#2b2829', icon: '🐕' },
  { name: 'Simba', species: 'Gato', breed: 'Persa amarelo', where: 'Varanda traseira e lavandaria (piso 2)', color: '#e9bd6c', icon: '🐈' },
  { name: 'Snow', species: 'Gato', breed: 'Persa branco/preto', where: 'Varanda traseira e lavandaria (piso 2)', color: 'linear-gradient(135deg,#f4f4f2 55%,#2a2828 56%)', icon: '🐈' }
];
function renderPets() {
  const petkit = store.devices.petkit;
  const cam = store.devices.camara_petcare;
  $('#pets').innerHTML = PETS.map(p => `<div class="pet"><div class="av" style="background:${p.color}">${p.icon}</div>
    <div><b>${p.name}</b><small>${p.species} · ${p.breed}</small><small>Zona: ${p.where}</small></div></div>`).join('');
  $('#pet-care').innerHTML = `
    <li>Caixa de areia Petkit Pura Max 2 <small>${petkit ? esc(stateText(petkit)) : '—'}</small></li>
    <li>Câmara Pet Care (lavandaria) <small>${cam ? esc(stateText(cam)) : '—'}</small></li>
    <li>Câmara de entrada (jardim, Lucky) <small>${store.devices.camara_entrada ? esc(stateText(store.devices.camara_entrada)) : '—'}</small></li>
    <li class="muted">Próximo passo: deteção de animais nas câmaras (Frigate no HA) → posição real no 3D.</li>`;
}

// ---------------------------------------------------------------- Home Assistant
let entQ = '';
let entDomain = '';
let entFree = false;
let importing = null;
async function loadEntities(refresh = false) {
  try {
    const j = await api(`/api/admin/entities${refresh ? '?refresh=1' : ''}`);
    entities = j.entities;
    haCfg = await api('/api/admin/config');
    status = await api('/api/admin/status');
  } catch (e) { if (refresh) toast(e.message, true); }
  const doms = [...new Set(entities.map(e => e.domain))].sort();
  $('#ent-domain').innerHTML = '<option value="">Todos os domínios</option>' + doms.map(d => `<option ${d === entDomain ? 'selected' : ''}>${d}</option>`).join('');
  render();
}
$('#ent-q').addEventListener('input', e => { entQ = e.target.value.toLowerCase(); renderHa(); });
$('#ent-domain').addEventListener('change', e => { entDomain = e.target.value; renderHa(); });
$('#ent-free').addEventListener('change', e => { entFree = e.target.checked; renderHa(); });
$('#ent-refresh').onclick = () => loadEntities(true);
function renderHa() {
  const ha = store?.ha || status?.ha;
  $('#ha-status').innerHTML = !ha ? '<p class="muted">Servidor sem suporte HA (reinicia o servidor).</p>' : `
    <p>${!ha.configured ? '<span class="pill warn">por configurar</span>' : ha.connected ? '<span class="pill ok">ligado</span>' : '<span class="pill err">desligado</span>'}
       ${ha.mode ? `<span class="tag">${ha.mode === 'ws' ? 'tempo real (WebSocket)' : 'leitura periódica'}</span>` : ''}</p>
    <p class="muted small">URL: ${esc(ha.url || '—')} · entidades: ${ha.entities} · ligadas: ${Object.keys(haCfg.local.map).length} · importadas: ${Object.keys(haCfg.local.imported || {}).length}</p>
    ${ha.lastError ? `<p class="small" style="color:var(--red)">Último erro: ${esc(ha.lastError)}</p>` : ''}
    ${ha.since ? `<p class="muted small">Ligado desde ${new Date(ha.since).toLocaleString('pt-PT')}${ha.lastEvent ? ` · último evento ${new Date(ha.lastEvent).toLocaleTimeString('pt-PT')}` : ''}</p>` : ''}`;
  if (document.activeElement?.closest?.('#ent-table')) return;
  const list = entities.filter(e => (!entDomain || e.domain === entDomain) && (!entFree || !e.usedBy) && (!entQ || `${e.entity_id} ${e.name}`.toLowerCase().includes(entQ)));
  let html = '<thead><tr><th>Entidade</th><th>Domínio</th><th>Estado</th><th>Ligada a</th><th></th></tr></thead><tbody>';
  if (!entities.length) html += `<tr><td colspan="5" class="muted">${ha?.configured ? 'Sem entidades (carrega em Atualizar).' : 'Configura HA_URL e HA_TOKEN no .env e reinicia o servidor.'}</td></tr>`;
  list.slice(0, 300).forEach(e => {
    html += `<tr><td class="name"><b>${esc(e.name)}</b><small>${esc(e.entity_id)}</small></td><td>${esc(e.domain)}${e.device_class ? ` <span class="tag">${esc(e.device_class)}</span>` : ''}</td>
      <td class="state">${esc(e.state)}${e.unit ? ` ${esc(e.unit)}` : ''}</td>
      <td>${e.usedBy ? `<b>${esc(store?.devices[e.usedBy]?.name || e.usedBy)}</b>` : '<span class="muted">—</span>'}</td>
      <td>${e.usedBy ? '' : `<button class="btn small" data-import="${esc(e.entity_id)}">Importar</button>`}</td></tr>`;
    if (importing === e.entity_id) {
      const key = e.entity_id.split('.')[1].replace(/[^a-z0-9_]/g, '_').slice(0, 40);
      html += `<tr class="import-row"><td colspan="5"><form class="import-form" id="imp-form">
        <input type="text" name="name" value="${esc(e.name)}" placeholder="Nome" required>
        <input type="text" name="room" placeholder="Divisão" required>
        <select name="floor">${haCfg.floors.map(f => `<option value="${f}">${FLOOR_PT[f]}</option>`).join('')}</select>
        <select name="type">${haCfg.types.map(t => `<option value="${t}" ${t === e.suggestedType ? 'selected' : ''}>${TYPE_PT[t] || t}</option>`).join('')}</select>
        <input type="text" name="key" value="${esc(key)}" pattern="[a-z0-9_]{1,40}" title="a-z, 0-9 e _" placeholder="chave">
        <button class="btn primary" type="submit">Adicionar ao dashboard</button>
        <button class="btn" type="button" data-cancel>Cancelar</button>
      </form></td></tr>`;
    }
  });
  $('#ent-table').innerHTML = html + '</tbody>';
  const f = $('#imp-form');
  if (f) {
    f.onsubmit = ev => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(f));
      run(api('/api/admin/import', { entity: importing, ...fd }), `${fd.name} adicionado (sem posição no 3D)`)
        .then(() => { importing = null; loadEntities(); }).catch(() => {});
    };
    f.querySelector('[data-cancel]').onclick = () => { importing = null; renderHa(); };
  }
}
$('#ent-table').addEventListener('click', e => {
  const b = e.target.closest('[data-import]');
  if (b) { importing = b.dataset.import; renderHa(); }
});

// ---------------------------------------------------------------- SmartThings por rotinas (sem a API paga)
// As rotinas da app SmartThings chamam um URL local através de um driver Edge no hub (Web Requestor).
let hooks = null;
let hookKey = 'maquina_roupa';
async function loadHooks() {
  try { hooks = await api('/api/admin/hooks'); } catch (e) { $('#st-hooks').innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
  if (!hooks.devices.some(d => d.key === hookKey)) hookKey = hooks.devices[0]?.key;
  renderHooks();
}
function hookHost() {
  const h = location.hostname;
  if (h && !['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'].includes(h)) return `${h}:${hooks.port}`;   // o hub precisa do IP real na LAN
  const lan = hooks.lanIps.find(ip => /^192\.168\.|^10\./.test(ip)) || hooks.lanIps[0] || 'IP-DO-PC';
  return `${lan}:${hooks.port}`;
}
const hookUrl = (key, v) => `http://${hookHost()}/api/hook/${hooks.token}/${key}/${v}`;
const HOOK_NOTE = {
  laundry: { washing: 'Rotina: "Se a máquina estiver a lavar"', drying: 'Rotina: "Se a máquina estiver a secar"', running: 'Qualquer ciclo a decorrer', paused: 'Ciclo em pausa', done: 'Rotina: "Se o ciclo terminar"', idle: 'Máquina parada / desligada' }
};
function renderHooks() {
  if (!hooks) return;
  const dev = hooks.devices.find(d => d.key === hookKey);
  $('#st-hooks').innerHTML = `
    <div class="toolbar" style="padding:0 16px">
      <select id="hook-dev">${hooks.devices.map(d => `<option value="${esc(d.key)}" ${d.key === hookKey ? 'selected' : ''}>${esc(d.name)} (${esc(TYPE_PT[d.type] || d.type)})</option>`).join('')}</select>
      <span class="muted small">Servidor: <code>${esc(hookHost())}</code></span>
      <button class="btn small" id="hook-renew">Gerar token novo</button>
    </div>
    ${dev ? `<table class="tbl"><thead><tr><th>Valor</th><th>URL para o Web Requestor (GET)</th><th></th></tr></thead><tbody>
      ${dev.values.map(v => `<tr><td><b>${esc(v)}</b>${HOOK_NOTE[dev.type]?.[v] ? `<small class="muted" style="display:block">${esc(HOOK_NOTE[dev.type][v])}</small>` : ''}</td>
        <td><code style="word-break:break-all;display:block;max-width:560px">${esc(hookUrl(dev.key, v))}</code></td>
        <td style="white-space:nowrap"><button class="btn small" data-hcopy="${esc(v)}">Copiar</button> <button class="btn small" data-htest="${esc(v)}">Testar</button></td></tr>`).join('')}
    </tbody></table>` : ''}`;
  $('#hook-dev').onchange = e => { hookKey = e.target.value; renderHooks(); };
  $('#hook-renew').onclick = () => {
    if (!armed.get('__hook') || armed.get('__hook') < Date.now()) { armed.set('__hook', Date.now() + 3000); toast('Clica outra vez para confirmar: as rotinas antigas deixam de funcionar'); return; }
    armed.delete('__hook');
    run(api('/api/admin/hook-token', {}), 'Token novo — atualiza os URLs no Web Requestor').then(loadHooks).catch(() => {});
  };
}
$('#st-hooks').addEventListener('click', e => {
  const c = e.target.closest('[data-hcopy]');
  if (c) {
    const u = hookUrl(hookKey, c.dataset.hcopy);
    (navigator.clipboard?.writeText(u) || Promise.reject()).then(() => toast('URL copiado'), () => toast('Seleciona e copia o URL à mão', true));
  }
  const t = e.target.closest('[data-htest]');
  if (t) {
    fetch(`/api/hook/${hooks.token}/${hookKey}/${t.dataset.htest}`).then(r => r.text().then(x => toast(r.ok ? `Gancho OK: ${hookKey} → ${t.dataset.htest}` : x, !r.ok)));
  }
});

// sessão da SmartThings web: aparelhos lidos e a que dispositivo do dashboard estão ligados
let stweb = null;
async function loadStWeb() {
  try { stweb = await api('/api/admin/st'); } catch (e) { $('#st-web').innerHTML = `<p class="muted" style="padding:0 16px">${esc(e.message)}</p>`; return; }
  renderStWeb();
}
function renderStWeb() {
  if (!stweb) return;
  const s = stweb.status;
  const pill = !s.configured ? '<span class="pill warn">sem sessão</span>' : s.expired ? '<span class="pill err">sessão expirada</span>' : s.connected ? '<span class="pill ok">ligada</span>' : '<span class="pill warn">a ligar…</span>';
  const opts = cur => `<option value="">— não ligar —</option>${Object.entries(store?.devices || {}).filter(([, d]) => !d.planned).map(([k, d]) => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}`;
  $('#st-web').innerHTML = `
    <div class="toolbar" style="padding:0 16px">${pill}
      <span class="muted small">${s.devices} aparelhos${s.lastUpdate ? ` · lido às ${new Date(s.lastUpdate).toLocaleTimeString('pt-PT')}` : ''}${s.lastError ? ` · ${esc(s.lastError)}` : ''}</span>
      <button class="btn small" id="st-restart">Voltar a ligar</button></div>
    ${!s.configured || s.expired ? '<p class="muted small" style="padding:0 16px">No PC do servidor, corre <code>node scripts/st-login.js</code>, inicia sessão na janela do Chrome e depois carrega em "Voltar a ligar".</p>' : ''}
    ${stweb.devices.length ? `<table class="tbl"><thead><tr><th>Aparelho SmartThings</th><th>Estado</th><th>Mostra no dashboard como</th></tr></thead><tbody>
      ${stweb.devices.map(d => `<tr><td class="name"><b>${esc(d.name)}</b><small>${d.health === 'OFFLINE' ? 'offline' : ''}</small></td>
        <td class="state">${esc(d.summary || '—')}</td>
        <td><select data-stmap="${esc(d.id)}">${opts(d.linkedTo)}</select>${d.explicit ? '' : ' <span class="tag">auto (nome)</span>'}</td></tr>`).join('')}
    </tbody></table>` : ''}`;
  $('#st-restart').onclick = () => run(api('/api/admin/st-restart', {}), 'A ligar à SmartThings…').then(() => setTimeout(loadStWeb, 3000)).catch(() => {});
}
$('#st-web').addEventListener('change', e => {
  const sel = e.target.closest('[data-stmap]');
  if (sel) run(api('/api/admin/stmap', { deviceId: sel.dataset.stmap, key: sel.value || null }), 'Ligação guardada').then(loadStWeb).catch(() => {});
});

// ---------------------------------------------------------------- definições (as mesmas do tablet)
const SET_UI = [
  { group: 'Mostrar no 3D' },
  { k: 'roof', label: 'Painéis solares na cobertura' },
  { k: 'labels', label: 'Etiquetas dos dispositivos' },
  { k: 'petLabels', label: 'Etiquetas dos animais' },
  { k: 'petModels', label: 'Animais em miniatura' },
  { group: 'Mostrar no ecrã' },
  { k: 'cardEnergy', label: 'Cartão Energia Hoje', note: 'só no operador' },
  { k: 'cardClimate', label: 'Cartão Clima & Conforto' },
  { k: 'cardScenes', label: 'Cenas' },
  { k: 'stOnly', label: 'Só o que está na SmartThings', note: 'teste: esconde planeados e o resto no tablet' },
  { k: 'weatherPill', label: 'Meteorologia na barra de topo' },
  { k: 'natal', label: 'Modo Natal', options: [['auto', 'Automático (1 dez – 6 jan)'], ['on', 'Ligado'], ['off', 'Desligado']] },
  { group: 'Simulação do tempo' },
  { k: 'wxSim', label: 'Tempo no 3D', options: [['auto', 'IPMA'], ['sun', 'Sol'], ['cloud', 'Nublado'], ['rain', 'Chuva'], ['storm', 'Trovoada'], ['snow', 'Neve'], ['fog', 'Nevoeiro']] },
  { group: 'Modo ambiente' },
  { k: 'idleMin', label: 'Modo ambiente após', options: [[0.25, '15 s'], [0.5, '30 s'], [2, '2 min'], [5, '5 min'], [0, 'Nunca']] },
  { group: 'Desempenho do tablet' },
  { k: 'tabletAo', label: 'Oclusão ambiente (qualidade em repouso)' },
  { k: 'tabletQuality', label: 'Qualidade', options: [['auto', 'Auto'], ['low', 'Leve'], ['high', 'Alta']], note: 'o tablet recarrega' }
];
function renderSettings() {
  const s = store.settings || {};
  $('#set-list').innerHTML = SET_UI.map(it => {
    if (it.group) return `<div class="set-group">${it.group}</div>`;
    const label = `<span>${it.label}${it.note ? `<small>${it.note}</small>` : ''}</span>`;
    if (it.options) return `<div class="set-row">${label}<div class="seg">${it.options.map(([v, t]) => `<button data-set="${it.k}" data-v="${v}" class="${String(s[it.k]) === String(v) ? 'active' : ''}">${t}</button>`).join('')}</div></div>`;
    return `<div class="set-row">${label}<button class="switch ${s[it.k] ? 'on' : ''}" data-set="${it.k}"></button></div>`;
  }).join('');
}
$('#set-list').addEventListener('click', e => {
  const b = e.target.closest('[data-set]');
  if (!b) return;
  const k = b.dataset.set;
  const s = store.settings || {};
  let v;
  if (b.dataset.v === undefined) v = !s[k];
  else v = typeof s[k] === 'number' || /^[0-9.]+$/.test(b.dataset.v) ? Number(b.dataset.v) : b.dataset.v;
  run(api('/api/settings', { [k]: v }), 'Aplicado no tablet').catch(() => {});
});

// ---------------------------------------------------------------- ecrãs emparelhados
async function renderPairing() {
  try {
    const { devices, you } = await api('/api/admin/pairing');
    const when = t => (t ? new Date(t).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
    $('#pair-table').innerHTML = '<thead><tr><th>Ecrã</th><th>Tipo</th><th>Emparelhado</th><th>Último acesso</th><th>Abre portas</th><th></th></tr></thead><tbody>' +
      (devices.map(d => `<tr><td class="name"><b>${esc(d.name)}</b>${d.id === you ? ' <span class="tag ha">este ecrã</span>' : ''}</td><td>${d.role === 'telemovel' ? 'Telemóvel' : 'Tablet'}</td><td class="muted">${when(d.created)}</td><td class="muted">${when(d.lastSeen)}</td>
        <td><button class="switch ${d.secure ? 'on' : ''}" data-secure="${esc(d.id)}" aria-label="Abre portas"></button></td>
        <td><button class="btn small" data-revoke="${esc(d.id)}">Revogar</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nenhum ecrã emparelhado ainda (o PC do servidor não precisa).</td></tr>') + '</tbody>';
  } catch (e) { $('#pair-table').innerHTML = `<tr><td class="muted">${esc(e.message)}</td></tr>`; }
}
$('#pair-table').addEventListener('click', e => {
  const sb = e.target.closest('[data-secure]');
  if (sb) run(api('/api/admin/secure', { id: sb.dataset.secure, secure: !sb.classList.contains('on') }), 'Guardado').then(renderPairing).catch(() => {});
  const rb = e.target.closest('[data-revoke]');
  if (rb) {
    if (rb.dataset.armed !== '1') { rb.dataset.armed = '1'; rb.textContent = 'Confirmar'; return; }
    run(api('/api/admin/revoke', { id: rb.dataset.revoke }), 'Ecrã revogado').then(renderPairing).catch(() => {});
  }
});

// ---------------------------------------------------------------- registo
async function loadLog() {
  try {
    const { log } = await api('/api/admin/log');
    $('#log-table').innerHTML = '<thead><tr><th>Hora</th><th>Tipo</th><th>Evento</th></tr></thead><tbody>' +
      (log.map(l => `<tr><td class="muted">${new Date(l.t).toLocaleTimeString('pt-PT')}</td><td><span class="tag ${l.kind === 'erro' ? 'sim' : l.kind === 'ha' ? 'ha' : ''}">${esc(l.kind)}</span></td><td>${esc(l.msg)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Sem eventos desde que o servidor arrancou.</td></tr>') + '</tbody>';
  } catch (e) { $('#log-table').innerHTML = `<tr><td class="muted">${esc(e.message)}</td></tr>`; }
}
setInterval(() => { if (view === 'log') loadLog(); }, 5000);

// ---------------------------------------------------------------- meteorologia
let weather = null;
fetch('/api/weather').then(r => (r.ok ? r.json() : null)).then(w => {
  weather = w;
  $('#ov-weather').innerHTML = !w ? 'Indisponível' : w.days.slice(0, 4).map(d => `<div class="bar-row"><span>${new Date(d.date).toLocaleDateString('pt-PT', { weekday: 'long' })}</span><span class="muted">${d.tMin.toFixed(0)}° / ${d.tMax.toFixed(0)}°</span><span class="muted">chuva ${d.rain}%</span></div>`).join('');
  render();
}).catch(() => { $('#ov-weather').textContent = 'Indisponível'; });

connect();
loadStatus().then(() => loadEntities());
show(view);
