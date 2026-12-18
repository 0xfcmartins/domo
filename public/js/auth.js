// Emparelhamento deste ecrã: quando a API responde "não emparelhado" (401), mostra a entrada do PIN da casa.
// Todos os pedidos à API passam por aqui (fetch embrulhado), por isso o resto da app não muda.
const realFetch = window.fetch.bind(window);
let shown = false;
const isPhone = /iPhone|iPod|Android.*Mobile|Mobile.*Android/i.test(navigator.userAgent);

function build() {
  const el = document.createElement('div');
  el.id = 'pair-overlay';
  const box = document.createElement('form');
  box.className = 'pair-box';
  const h = document.createElement('h2'); h.textContent = 'Emparelhar este ecrã';
  const p = document.createElement('p'); p.textContent = 'Escreve o PIN da casa (aparece no terminal do servidor). Só é preciso uma vez neste aparelho.';
  const pin = document.createElement('input'); pin.type = 'password'; pin.inputMode = 'numeric'; pin.autocomplete = 'off'; pin.placeholder = 'PIN'; pin.required = true;
  const name = document.createElement('input'); name.type = 'text'; name.maxLength = 40; name.value = isPhone ? 'Telemóvel' : 'Tablet'; name.placeholder = 'Nome deste ecrã';
  const role = document.createElement('select');
  [['tablet', 'Tablet (pode abrir portas)'], ['telemovel', 'Telemóvel (não abre portas por omissão)']].forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; role.append(o); });
  role.value = isPhone ? 'telemovel' : 'tablet';
  const err = document.createElement('small'); err.className = 'pair-err';
  const go = document.createElement('button'); go.type = 'submit'; go.textContent = 'Emparelhar';
  box.append(h, p, pin, name, role, err, go);
  box.addEventListener('submit', async e => {
    e.preventDefault();
    go.disabled = true; err.textContent = '';
    try {
      const r = await realFetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: pin.value, name: name.value, role: role.value }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { location.reload(); return; }
      err.textContent = r.status === 429 ? `Demasiadas tentativas. Tenta daqui a ${j.retryS || 60} s.` : 'PIN errado.';
    } catch { err.textContent = 'Sem ligação ao servidor.'; }
    go.disabled = false; pin.value = ''; pin.focus();
  });
  el.append(box);
  document.body.append(el);
  pin.focus();
}
function show() {
  if (shown) return;
  shown = true;
  if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
}

window.fetch = async (input, init) => {
  const r = await realFetch(input, init);
  if (r.status === 401 && String(typeof input === 'string' ? input : input?.url).includes('/api/')) r.clone().json().then(j => { if (j?.pair) show(); }).catch(() => {});
  return r;
};
realFetch('/api/auth/me').then(r => r.json()).then(j => { if (!j.paired) show(); }).catch(() => {});
window.domoAuthCheck = () => realFetch('/api/auth/me').then(r => r.json()).then(j => { if (!j.paired) show(); }).catch(() => {});   // chamada quando o SSE cai
