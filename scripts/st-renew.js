// Renova a sessão da SmartThings web quando expira: abre o Chrome normal com o perfil do st-login,
// preenche o email e a password guardados no cofre do Linux e grava os cookies novos.
// Não disfarça que é um programa. Perante captcha, 2FA ou qualquer página que não conheça, desiste.
//
// Saída: 0 renovada · 2 precisa de ti · 3 agora não dá (sem ecrã, cofre fechado, perfil em uso) · 1 erro
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PROFILE = process.env.ST_PROFILE || path.join(__dirname, '..', 'config', 'st-profile');
const SESSION = path.join(PROFILE, 'session.json');
const START = 'https://my.smartthings.com/location';
const PORT = 9400 + Math.floor(Math.random() * 400);
const LIMIT_MS = Number(process.env.ST_RENEW_LIMIT_MS) || 120e3;
const STUCK_MS = Number(process.env.ST_RENEW_STUCK_MS) || 25e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let chrome = null;
async function finish(code, msg) {
  console.log(msg);
  if (chrome) { chrome.kill('SIGTERM'); await sleep(1500); }
  process.exit(code);
}

// um pedido ao Chrome que nunca fica pendurado (as páginas navegam a meio)
async function cdp(wsUrl, method, params = {}) {
  const ws = new WebSocket(wsUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method}: sem resposta`)), 8000);
      ws.onerror = () => reject(new Error(`${method}: falhou`));
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
      ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id !== 1) return; clearTimeout(timer); resolve(d.result || {}); };
    });
  } finally { try { ws.close(); } catch { /* já fechado */ } }
}
const evaluate = async (page, expression) => (await cdp(page.webSocketDebuggerUrl, 'Runtime.evaluate', { expression, returnByValue: true })).result?.value;

const visible = sel => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.offsetParent && !e.disabled)`;
const button = re => `[...document.querySelectorAll('button, a, input[type=submit], [role=button]')].find(e => e.offsetParent && ${re}.test((e.innerText || e.value || '').trim()))`;

// o texto vai por Input.insertText: a password nunca entra numa expressão JavaScript, argumento ou registo
async function fill(page, selector, text, submit) {
  const ready = await evaluate(page, `(() => { const i = ${visible(selector)}; if (!i || !(${button(submit)})) return false; i.focus(); i.select(); return true; })()`);
  if (!ready) return false;
  const url = new URL(await evaluate(page, 'location.href'));
  if (url.protocol !== 'https:' || url.hostname !== 'account.samsung.com') return false;
  await cdp(page.webSocketDebuggerUrl, 'Input.insertText', { text });
  await sleep(500);
  await evaluate(page, `(${button(submit)})?.click()`);
  return true;
}

function credentials() {
  if (process.env.ST_TEST_CREDENTIALS) return JSON.parse(process.env.ST_TEST_CREDENTIALS);
  const r = spawnSync('/usr/bin/python3', [path.join(__dirname, 'st-secret.py'), 'get'], { encoding: 'utf-8', timeout: 20000 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

async function main() {
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) await finish(3, 'sem ecrã: falta iniciar sessão no PC');
  try {
    const pid = Number(fs.readlinkSync(path.join(PROFILE, 'SingletonLock')).split('-').pop());
    if (pid) { process.kill(pid, 0); await finish(3, 'o perfil do Chrome está em uso'); }
  } catch { /* sem bloqueio */ }
  const creds = credentials();
  if (!creds) await finish(3, 'sem login guardado ou cofre de passwords fechado');

  const extra = process.env.ST_CHROME_ARGS ? JSON.parse(process.env.ST_CHROME_ARGS) : [];
  chrome = spawn(process.env.CHROME || 'google-chrome', [
    `--user-data-dir=${PROFILE}`, '--password-store=basic', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`, ...extra, START
  ], { stdio: 'ignore' });

  const sent = {};
  const began = Date.now();
  let where = '';
  let since = Date.now();
  while (Date.now() - began < LIMIT_MS) {
    await sleep(2000);
    let page;
    try {
      const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(5000) })).json();
      page = tabs.find(t => t.type === 'page' && /^https:/.test(t.url));
    } catch { continue; }
    if (!page) continue;
    const url = new URL(page.url);
    const here = url.hostname + url.pathname;
    if (here !== where) { where = here; since = Date.now(); }
    const stuck = Date.now() - since > STUCK_MS;
    try {
      if (url.hostname === 'account.samsung.com') {
        if (/change-password/.test(url.pathname)) {
          await evaluate(page, `(${button('/^(mais tarde|agora não|depois|later|not now)$/i')})?.click()`);
          if (stuck) await finish(2, 'a Samsung mostra o aviso de mudança de password');
        } else if (/\/sign-in\/password$/.test(url.pathname)) {
          if (!sent.password) sent.password = await fill(page, 'input[type=password]', creds.password, '/^(iniciar sessão|sign in)$/i');
          if (stuck) await finish(2, sent.password ? 'a Samsung não aceitou a password (ou pede captcha)' : 'página da password diferente do esperado');
        } else if (/\/(oauth2\/authorize|sign-in)$/.test(url.pathname)) {
          if (!sent.email) sent.email = await fill(page, 'input[type=email], input[type=text]', creds.email, '/^(seguinte|next)$/i');
          if (stuck) await finish(2, 'a página de entrada não avançou (captcha?)');
        } else if (stuck) await finish(2, `a Samsung pede um passo manual (${url.pathname})`);
      } else if (url.hostname === 'my.smartthings.com' && !url.pathname.startsWith('/login')) {
        if (Date.now() - since < 4000) continue;
        const { cookies = [] } = await cdp(page.webSocketDebuggerUrl, 'Network.getAllCookies');
        const keep = cookies.filter(c => /(smartthings|samsung)\.com$/.test(c.domain));
        if (keep.some(c => c.domain.endsWith('smartthings.com'))) {
          fs.writeFileSync(`${SESSION}.novo`, JSON.stringify({ savedAt: new Date().toISOString(), cookies: keep }), { mode: 0o600 });
          fs.renameSync(`${SESSION}.novo`, SESSION);
          await finish(0, 'sessão renovada');
        }
      }
    } catch { /* a página navegou a meio: volta a ver na próxima volta */ }
  }
  // sem ter chegado à página da Samsung é falha de rede: volta a tentar mais tarde em vez de ficar parado
  await finish(where.startsWith('account.samsung.com') ? 2 : 1, `não chegou à SmartThings (parou em ${where || 'nenhuma página'})`);
}

main().catch(err => finish(1, `erro: ${err.message}`));
