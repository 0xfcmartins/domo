// Início de sessão na SmartThings web (my.smartthings.com) para o servidor ler o estado dos aparelhos
// que só existem lá (ex.: máquina Bespoke AI), sem a API paga.
//
//   node scripts/st-login.js
//
// Abre um Chrome normal com um perfil próprio (config/st-profile/). Inicias sessão à mão (2FA, captcha,
// "manter sessão"); a palavra-passe nunca passa por este código nem fica guardada. Quando voltares a
// my.smartthings.com, o Chrome fecha e a sessão fica no perfil (trata-o como a própria conta Samsung:
// está fora do git e só o teu utilizador o lê).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PROFILE = path.join(__dirname, '..', 'config', 'st-profile');
const START = 'https://my.smartthings.com/location';
const SESSION = path.join(PROFILE, 'session.json');
const PORT = 9400 + Math.floor(Math.random() * 400);
const sleep = ms => new Promise(r => setTimeout(r, ms));

fs.mkdirSync(PROFILE, { recursive: true, mode: 0o700 });
fs.chmodSync(PROFILE, 0o700);
const lock = path.join(PROFILE, 'SingletonLock');
try {
  const target = fs.readlinkSync(lock);                 // "host-pid"
  const pid = Number(target.split('-').pop());
  if (pid) { process.kill(pid, 0); console.error('O perfil está em uso (o servidor está a ler a SmartThings?). Para o servidor e tenta outra vez.'); process.exit(1); }
} catch { /* sem bloqueio */ }

const chrome = process.env.CHROME || 'google-chrome';
const ch = spawn(chrome, [
  `--user-data-dir=${PROFILE}`, '--password-store=basic', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, '--remote-allow-origins=http://127.0.0.1', START
], { stdio: ['ignore', 'ignore', 'pipe'], detached: false });
ch.stderr?.on('data', () => {});                       // o Chrome pode relançar-se: decide-se pela porta de depuração

let done = false;
// todos os cookies do browser (incluindo os de sessão) pelo protocolo de depuração
async function allCookies() {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const res = await new Promise(r => { ws.onmessage = m => r(JSON.parse(m.data)); ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' })); });
  ws.close();
  return res.result?.cookies || [];
}
let sawLogin = false;
let stable = 0;
let misses = 0;
(async () => {
  console.log('Inicia sessão na janela do Chrome que abriu (tens 10 minutos)…');
  const until = Date.now() + 10 * 60e3;
  while (Date.now() < until) {
    await sleep(2000);
    let tabs;
    try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); misses = 0; } catch {
      if (++misses >= 8) { console.log('A janela do Chrome foi fechada antes de terminar o início de sessão.'); process.exit(1); }
      continue;
    }
    const pages = tabs.filter(t => t.type === 'page');
    if (pages.some(t => /account\.smartthings\.com|account\.samsung\.com/.test(t.url))) sawLogin = true;
    const onApp = pages.some(t => /^https:\/\/my\.smartthings\.com\/(?!login)/.test(t.url));
    stable = onApp ? stable + 1 : 0;
    if (!onApp || stable < 2) continue;
    // só conta quando a SmartThings já deu cookies de sessão (os de sessão não vão para o disco:
    // guardam-se à parte, em session.json, só legível pelo teu utilizador)
    const cookies = await allCookies().catch(() => []);
    const st = cookies.filter(c => /(^|\.)smartthings\.com$/.test(c.domain.replace(/^\./, '')));
    if (st.length) {
      fs.writeFileSync(SESSION, JSON.stringify({ savedAt: new Date().toISOString(), cookies: cookies.filter(c => /smartthings\.com|samsung\.com/.test(c.domain)) }), { mode: 0o600 });
      fs.chmodSync(SESSION, 0o600);
      done = true;
      console.log('Sessão iniciada. O servidor já pode ler a SmartThings (reinicia-o se estiver ligado).');
      ch.kill('SIGTERM');
      await sleep(1500);
      process.exit(0);
    }
  }
  console.log('Passaram 10 minutos sem sessão iniciada.');
  ch.kill('SIGTERM');
  process.exit(1);
})();
