// Emparelhamento de ecrãs (tablet, telemóvel): PIN da casa uma vez -> token por aparelho.
// No servidor só fica o hash do token. O PC onde corre o servidor (localhost) é de confiança.
const crypto = require('crypto');
const path = require('path');
const { writeJsonAtomic, readJsonSafe } = require('./atomic');

const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a ?? '')); const y = Buffer.from(String(b ?? '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

class Auth {
  constructor({ dir, envPin, log = () => {} }) {
    this.file = path.join(dir, 'auth.json');
    this.log = log;
    const saved = readJsonSafe(this.file, m => log(m)) || {};
    this.devices = Array.isArray(saved.devices) ? saved.devices : [];
    this.pinFromEnv = !!envPin;
    this.pin = envPin || saved.pin || String(crypto.randomInt(100000, 1000000));
    this.fails = new Map();                                   // ip -> { n, until }
    if (!envPin && saved.pin !== this.pin) this.save();
  }
  save() { writeJsonAtomic(this.file, { pin: this.pinFromEnv ? undefined : this.pin, devices: this.devices }); }

  pinOk(given) { return safeEq(given, this.pin); }

  // devolve { token, device } ou { error, retryS }
  pair(pin, { name, role, ip }) {
    const f = this.fails.get(ip);
    if (f && f.until > Date.now()) return { error: 'demasiadas tentativas', retryS: Math.ceil((f.until - Date.now()) / 1000) };
    if (!this.pinOk(pin)) {
      const n = (f?.n || 0) + 1;
      this.fails.set(ip, { n, until: n >= 5 ? Date.now() + 60e3 : 0 });
      if (n >= 5) this.fails.set(ip, { n: 0, until: Date.now() + 60e3 });
      return { error: 'PIN errado' };
    }
    this.fails.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    const r = role === 'telemovel' ? 'telemovel' : 'tablet';
    const device = { id: crypto.randomBytes(6).toString('hex'), name: String(name || 'Ecrã').slice(0, 40), role: r, secure: r === 'tablet', hash: sha(token), created: new Date().toISOString(), lastSeen: null };
    this.devices.push(device);
    this.save();
    return { token, device: this.view(device) };
  }
  verify(token) {
    if (!token) return null;
    const h = sha(token);
    const d = this.devices.find(x => safeEq(x.hash, h));
    if (!d) return null;
    if (!d.lastSeen || Date.now() - Date.parse(d.lastSeen) > 10 * 60e3) { d.lastSeen = new Date().toISOString(); this.save(); }   // não escreve a cada pedido
    return d;
  }
  view(d) { const { hash, ...pub } = d; return pub; }
  list() { return this.devices.map(d => this.view(d)); }
  revoke(id) { const n = this.devices.length; this.devices = this.devices.filter(d => d.id !== id); if (this.devices.length !== n) this.save(); return this.devices.length !== n; }
  setSecure(id, secure) { const d = this.devices.find(x => x.id === id); if (!d) return false; d.secure = !!secure; this.save(); return true; }
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}

module.exports = { Auth, parseCookies };
