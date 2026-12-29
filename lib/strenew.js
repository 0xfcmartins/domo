// Decide quando tentar renovar a sessão da SmartThings e corre o scripts/st-renew.js.
// Regras: só com a sessão expirada; no máximo uma tentativa por hora e quatro por dia; depois de um
// captcha, 2FA ou password recusada fica parado até entrares à mão ou voltares a guardar o login.
const { execFile } = require('child_process');
const fs = require('fs');

const MIN_GAP_MS = 60 * 60e3;
const MAX_PER_DAY = 4;

// devolve null (pode tentar) ou o motivo para não tentar: 'precisa' | 'espera'
function blockedReason(state, now, sessionMtime) {
  if (state.blocked && state.blocked.session === sessionMtime) return 'precisa';
  const recent = (state.attempts || []).filter(t => now - t < 24 * 3600e3);
  if (recent.length >= MAX_PER_DAY) return 'espera';
  if (recent.length && now - recent[recent.length - 1] < MIN_GAP_MS) return 'espera';
  return null;
}

// o estado novo depois de uma tentativa; 3 = nem chegou a tentar, não conta
function afterAttempt(state, now, sessionMtime, code) {
  if (code === 3) return state;
  const attempts = [...(state.attempts || []).filter(t => now - t < 24 * 3600e3), now];
  return { attempts, blocked: code === 2 ? { session: sessionMtime } : null };
}

function runInDesktop(script) {
  // uma unidade à parte apanha o DISPLAY da sessão gráfica, mesmo que o domo tenha arrancado antes dela
  return new Promise(resolve => {
    execFile('systemd-run', ['--user', '--wait', '--pipe', '--collect', '--quiet', '--unit=domo-st-renew', process.execPath, script],
      { timeout: 5 * 60e3 }, (err, stdout) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, msg: stdout.trim().split('\n').pop() || err?.message || '' }));
  });
}

class StRenewer {
  constructor({ stweb, script, statePath, log, onChange, run = runInDesktop, now = Date.now }) {
    Object.assign(this, { stweb, script, statePath, log, onChange, run, now });
    this.status = null;                 // null | 'a renovar' | 'precisa' | 'espera'
    this.busy = false;
  }

  start() {
    this.stweb.on('disconnected', () => this.check());
    this.stweb.on('connected', () => this.set(null));
    setInterval(() => this.check(), 5 * 60e3).unref();
    this.check();
  }

  set(status) {
    if (status === this.status) return;
    this.status = status;
    this.onChange?.();
  }

  async check() {
    if (this.busy || !this.stweb.expired) return;
    let mtime;
    try { mtime = fs.statSync(this.stweb.sessionPath).mtimeMs; } catch { return; }
    let state = {};
    try { state = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')); } catch { /* primeira vez */ }
    const why = blockedReason(state, this.now(), mtime);
    if (why) return this.set(why);
    this.busy = true;
    this.set('a renovar');
    try {
      // a tentativa fica registada antes de correr: um reinício a meio não a repete
      const started = this.now();
      this.save(afterAttempt(state, started, mtime, 1));
      const { code, msg } = await this.run(this.script);
      this.log(`renovação automática: ${msg}`);
      this.save(afterAttempt(state, started, mtime, code));
      if (code === 0) { this.set(null); this.stweb.restart(); }
      else this.set(code === 2 ? 'precisa' : 'espera');
    } finally { this.busy = false; }
  }

  save(state) {
    try { fs.writeFileSync(this.statePath, JSON.stringify(state), { mode: 0o600 }); } catch (err) { this.log(`não gravei o estado da renovação: ${err.message}`); }
  }
}

module.exports = { StRenewer, blockedReason, afterAttempt };
