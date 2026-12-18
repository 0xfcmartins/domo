// Cópia diária da pasta config/ (sem o perfil do Chrome da SmartThings, que é grande e se refaz com o login).
// Mantém os últimos KEEP dias em config/backups/AAAA-MM-DD/. Falhas são só avisadas: nunca derrubam o servidor.
'use strict';
const fs = require('fs');
const path = require('path');

const SKIP = new Set(['backups', 'st-profile']);

function dayStamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function backupConfig(dir, { keep = 7, now = new Date(), log = () => {} } = {}) {
  try {
    const root = path.join(dir, 'backups');
    const dest = path.join(root, dayStamp(now));
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
      for (const f of fs.readdirSync(dir)) {
        const src = path.join(dir, f);
        if (SKIP.has(f) || !fs.statSync(src).isFile() || /\.(tmp|corrupt-.*)$/.test(f)) continue;
        fs.copyFileSync(src, path.join(dest, f));
        fs.chmodSync(path.join(dest, f), 0o600);
      }
      log(`[backup] config copiada para ${dest}`);
    }
    const old = fs.readdirSync(root).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().slice(0, -keep);
    old.forEach(n => fs.rmSync(path.join(root, n), { recursive: true, force: true }));
    return dest;
  } catch (e) {
    log(`[backup] falhou: ${e.message}`);
    return null;
  }
}

module.exports = { backupConfig, dayStamp };
