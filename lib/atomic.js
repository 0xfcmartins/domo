// Escrita e leitura segura de ficheiros JSON de configuração.
// Um corte de luz a meio de um writeFileSync deixava o ficheiro truncado e o arranque seguinte perdia tudo.
const fs = require('fs');

function writeJsonAtomic(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  const data = JSON.stringify(obj, null, 2) + '\n';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.copyFileSync(file, `${file}.bak`); } catch { /* ainda não existia */ }
  fs.renameSync(tmp, file);
}

// Lê um JSON; se estiver estragado tenta a cópia .bak; se também falhar, põe o estragado de lado
// (.corrupt-<data>) para não ser sobrescrito e devolve null. `warn` recebe o que aconteceu.
function readJsonSafe(file, warn = () => {}) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf-8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  try { return JSON.parse(raw); } catch { /* estragado */ }
  try {
    const bak = JSON.parse(fs.readFileSync(`${file}.bak`, 'utf-8'));
    warn(`${file} estava estragado: recuperado da cópia .bak`);
    fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
    return bak;
  } catch { /* sem cópia utilizável */ }
  try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* já não existe */ }
  warn(`${file} estava estragado e não há cópia: arranca vazio (o ficheiro ficou guardado como .corrupt)`);
  return null;
}

module.exports = { writeJsonAtomic, readJsonSafe };
