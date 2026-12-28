// Registo de quanto dura a sessão web da SmartThings.
// De 10 em 10 min pede a página com os cookies guardados: um redirecionamento para o login = expirou.
// (A ligação em tempo real pode sobreviver à sessão, por isso não chega esperar que ela caia.)
// Só se escrevem datas, durações e NOMES de cookies, nunca valores.
const fs = require('fs');

const PROBE_MS = 10 * 60e3;

class StSessionLog {
  constructor({ stweb, logPath, statePath, probe, now = Date.now }) {
    this.stweb = stweb;
    this.logPath = logPath;
    this.statePath = statePath;
    this.probe = probe || (() => this.fetchProbe());
    this.now = now;
    try { this.state = JSON.parse(fs.readFileSync(statePath, 'utf-8')); } catch { this.state = {}; }
  }

  start() {
    this.write('servidor arrancou');
    this.stweb.on('connected', () => { this.write('ligação em tempo real: ligada'); this.check(); });
    this.stweb.on('disconnected', (err) => this.write(`ligação em tempo real: caiu (${err?.message || '?'})`));
    this.check();
    setInterval(() => this.check(), PROBE_MS).unref();
  }

  write(text) {
    try { fs.appendFileSync(this.logPath, `${stamp(this.now())}  ${text}\n`, { mode: 0o600 }); } catch { /* sem registo, o resto continua */ }
  }

  save() {
    try { fs.writeFileSync(this.statePath, JSON.stringify(this.state), { mode: 0o600 }); } catch { /* idem */ }
  }

  async fetchProbe() {
    const res = await fetch('https://my.smartthings.com/location', {
      headers: { cookie: this.stweb.cookieJar(), 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126' },
      redirect: 'manual', signal: AbortSignal.timeout(15000)
    });
    const location = res.headers.get('location') || '';
    const renewed = res.headers.getSetCookie().map(c => c.split('=')[0]).sort().join(', ');
    const expired = res.status >= 300 && res.status < 400 && /login|account\./.test(location);
    return { ok: res.status === 200, expired, status: res.status, renewed };
  }

  async check() {
    let login;
    try { login = fs.statSync(this.stweb.sessionPath).mtimeMs; } catch { return; }
    if (login !== this.state.login) {
      this.state = { login, lastOk: null, expired: false };
      this.write(`novo início de sessão (feito a ${stamp(login)})`);
      this.save();
    }
    if (this.state.expired) return;
    let r;
    try { r = await this.probe(); } catch { return; }             // sem rede não diz nada sobre a sessão
    const t = this.now();
    if (r.expired) {
      this.state.expired = true;
      const last = this.state.lastOk ? `última vez válida ${stamp(this.state.lastOk)}, ${hours(this.state.lastOk - login)} após o início` : 'nunca foi vista válida';
      this.write(`SESSÃO EXPIRADA ao fim de no máximo ${hours(t - login)} (${last})`);
    } else if (r.ok) {
      if (!this.state.lastOk) this.write('sessão válida');
      this.state.lastOk = t;
      if (r.renewed && r.renewed !== this.state.renewed) {
        this.state.renewed = r.renewed;
        this.write(`a SmartThings renovou cookies: ${r.renewed}`);
      }
    } else {
      this.write(`resposta inesperada: HTTP ${r.status}`);
    }
    this.save();
  }
}

const stamp = (ms) => new Date(ms).toLocaleString('sv-SE');
const hours = (ms) => `${(ms / 3600e3).toFixed(1)} h`;

module.exports = { StSessionLog };
