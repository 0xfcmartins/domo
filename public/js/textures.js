import * as THREE from 'three';

// Soalho: 1 tile = 1,6 m (8 tábuas de 20 cm, juntas desencontradas). Determinístico.
export function createWoodTexture(tones = ['#b0835a', '#a77950', '#b98d62', '#9f7149', '#ad8057', '#b5895e']) {
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const planks = 8;
  const pw = S / planks;
  for (let i = 0; i < planks; i++) {
    const x = i * pw;
    let y = -rnd() * S;
    while (y < S) {
      const len = S * (0.45 + rnd() * 0.5);
      ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
      ctx.fillRect(x, y, pw, len);
      // veios
      ctx.strokeStyle = 'rgba(80, 48, 22, 0.16)';
      ctx.lineWidth = 1.2;
      for (let g = 0; g < 14; g++) {
        const gx = x + 4 + rnd() * (pw - 8);
        ctx.beginPath();
        ctx.moveTo(gx, y);
        ctx.bezierCurveTo(gx + 4 * (rnd() - 0.5), y + len * 0.33, gx + 4 * (rnd() - 0.5), y + len * 0.66, gx, y + len);
        ctx.stroke();
      }
      // nós ocasionais
      if (rnd() < 0.25) {
        ctx.fillStyle = 'rgba(90, 55, 25, 0.28)';
        ctx.beginPath();
        ctx.ellipse(x + pw * (0.3 + rnd() * 0.4), y + len * rnd(), 3 + rnd() * 3, 6 + rnd() * 6, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(55, 32, 14, 0.45)';
      ctx.fillRect(x, y + len - 1.5, pw, 1.5);   // junta topo
      y += len;
    }
    ctx.fillStyle = 'rgba(55, 32, 14, 0.40)';
    ctx.fillRect(x, 0, 1.5, S);                    // junta lateral
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createMarbleTexture({ base = '#f3ede4', vein = 'rgba(184, 138, 78, 0.42)', fine = 'rgba(140, 125, 110, 0.24)' } = {}) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 512, 512);

  for (let v = 0; v < 14; v++) {
    ctx.strokeStyle = v % 3 === 0 ? vein : fine;
    ctx.lineWidth = v % 3 === 0 ? 2.4 : 1.2;
    ctx.beginPath();
    let x = Math.random() * 512;
    let y = 0;
    ctx.moveTo(x, y);
    while (y < 512) {
      y += 32;
      x += (Math.random() - 0.42) * 38;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createTileTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#e4d8c6';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.10)' : 'rgba(150,120,90,0.07)';
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 3, 3);
  }
  ctx.strokeStyle = 'rgba(140, 115, 85, 0.30)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= 256; i += 128) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createGrassTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#477d3e';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1800; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#55914a' : '#3a6932';
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 2, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Portão de garagem em lâminas horizontais escuras (renders Garden Prestige)
// Lâminas horizontais (portão da garagem e estores exteriores). Cores configuráveis.
export function createSlatTexture({ base = '#1c1d20', slat = '#2a2c30', highlight = null } = {}) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 128, 256);
  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = slat;
    ctx.fillRect(0, y, 128, 11);
    if (highlight) {
      ctx.fillStyle = highlight;
      ctx.fillRect(0, y, 128, 2);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, y + 11, 128, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Reboco pintado liso (fachada verde pistácio, R/C cinza-claro, muros cinzentos — foto da obra).
// Variação muito suave de tinta + grão fino. 1 tile = 1,5 m.
export function createRenderTexture(base = '#b8d29e') {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  let seed = 23;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 160; i++) {
    const r = 30 + rnd() * 70;
    const cx = rnd() * S;
    const cy = rnd() * S;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    gr.addColorStop(0, rnd() < 0.5 ? 'rgba(255,255,255,0.012)' : 'rgba(0,0,0,0.012)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(0, 0, S, S);
  }
  for (let i = 0; i < 16000; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.04)';
    ctx.fillRect(rnd() * S, rnd() * S, 1.2, 1.2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

// Porcelânico polido de grande formato (R/C, fotos da moradia acabada): 1 tile = 1,2 m → peças 60×120.
export function createPorcelainTexture(base = '#ddd5c8') {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  let seed = 31;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 120; i++) {
    const cx = rnd() * S;
    const cy = rnd() * S;
    const r = 30 + rnd() * 90;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, rnd() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(120,100,80,0.04)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  }
  ctx.fillStyle = 'rgba(120, 105, 85, 0.35)';
  ctx.fillRect(0, 0, S, 1.5);
  ctx.fillRect(0, S / 2, S, 1.5);
  ctx.fillRect(0, 0, 1.5, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}
