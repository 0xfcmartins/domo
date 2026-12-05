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
], { stdio: 'ignore' });
ch.on('exit', () => { if (!done) { console.log('Chrome fechado antes de terminar o início de sessão.'); process.exit(1); } });

let done = false;
let sawLogin = false;
let stable = 0;
(async () => {
  console.log('Inicia sessão na janela do Chrome que abriu (tens 10 minutos)…');
  const until = Date.now() + 10 * 60e3;
  while (Date.now() < until) {
    await sleep(2000);
    let tabs;
    try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { continue; }
    const pages = tabs.filter(t => t.type === 'page');
    if (pages.some(t => /account\.smartthings\.com|account\.samsung\.com/.test(t.url))) sawLogin = true;
    const onApp = pages.some(t => /^https:\/\/my\.smartthings\.com\/(?!login)/.test(t.url));
    stable = onApp ? stable + 1 : 0;
    if (onApp && (sawLogin || stable >= 3)) {          // já tinha sessão: 3 leituras seguidas na app
      await sleep(4000);                                  // deixa a app gravar os cookies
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
