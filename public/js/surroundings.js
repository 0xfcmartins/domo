// Envolvente da casa: terreno, rua, passeio e plantas, para a moradia não ficar pousada no vazio.
// Tudo o que é plano (rua, passeio, sombra de contacto, sombra das árvores) é pintado numa só
// textura; as plantas são fundidas por material. Custa meia dúzia de chamadas de desenho.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// área do terreno em coordenadas do mundo: a casa e o jardim ocupam x ±3,3 e z −6,8..12,6
const X0 = -14, X1 = 14, Z0 = -19, Z1 = 24;
const PX = 24;   // píxeis por metro

// ruído determinístico, para o desenho ser igual em todos os arranques
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// árvores e arbustos: [x, z, escala]. A câmara olha de −x/+z: desse lado só plantas baixas
const TREES = [[6.6, -3.5, 1.1], [7.4, 3.2, 0.9], [6.2, 10.4, 1.0], [8.2, 16.6, 1.25], [-5.6, -15.6, 1.0], [2.4, -16.2, 1.15], [8.6, -15.2, 0.9], [-7.4, 17.4, 0.75]];
const SHRUBS = [[4.3, -5.6], [4.4, -1.2], [4.2, 1.4], [4.5, 6.3], [4.3, 8.0], [4.4, 13.6], [-4.4, -5.8], [-4.5, -4.6], [-4.3, 9.4], [-4.5, 10.6], [-4.4, 11.8], [1.2, 15.6], [2.1, 15.9], [3.0, 15.5]];
const LAMPS = [[5.4, -8.1], [-7.2, -8.1]];

function groundTexture() {
  const c = document.createElement('canvas');
  c.width = (X1 - X0) * PX;
  c.height = (Z1 - Z0) * PX;
  const g = c.getContext('2d');
  const x = v => (v - X0) * PX, z = v => (v - Z0) * PX;
  const rect = (x0, z0, x1, z1, fill) => { g.fillStyle = fill; g.fillRect(x(x0), z(z0), (x1 - x0) * PX, (z1 - z0) * PX); };
  const speckle = (x0, z0, x1, z1, n, colors, size) => {
    for (let i = 0; i < n; i++) {
      g.fillStyle = colors[(rnd() * colors.length) | 0];
      g.fillRect(x(x0 + rnd() * (x1 - x0)), z(z0 + rnd() * (z1 - z0)), size, size);
    }
  };
  const soft = (cx, cz, r, alpha) => {
    const grd = g.createRadialGradient(x(cx), z(cz), 0, x(cx), z(cz), r * PX);
    grd.addColorStop(0, `rgba(30,28,18,${alpha})`);
    grd.addColorStop(1, 'rgba(30,28,18,0)');
    g.fillStyle = grd;
    g.fillRect(x(cx - r), z(cz - r), 2 * r * PX, 2 * r * PX);
  };

  // relvado em tom seco, para não competir com o jardim da casa
  rect(X0, Z0, X1, Z1, '#a3a687');
  speckle(X0, Z0, X1, Z1, 14000, ['#9a9e7f', '#aaad8f', '#959a79', '#b0b095'], 4);

  // rua: passeio, lancil, faixa e passeio do outro lado
  rect(X0, -8.9, X1, -6.9, '#c6bfb4');
  rect(X0, -13.5, X1, -9.1, '#6d6b69');
  speckle(X0, -13.5, X1, -9.1, 4200, ['#666462', '#767370', '#5f5d5c'], 3);
  rect(X0, -9.1, X1, -8.9, '#ddd8cf');
  rect(X0, -13.7, X1, -13.5, '#ddd8cf');
  rect(X0, -14.9, X1, -13.7, '#c6bfb4');
  for (let v = X0 + 0.6; v < X1; v += 2.6) rect(v, -11.36, v + 1.3, -11.24, '#d9d3c4');
  rect(-2.2, -8.9, 2.2, -6.76, '#b3aca1');                       // entrada da garagem
  // passeio pedonal junto ao portão do jardim
  rect(X0, 12.65, X1, 14.3, '#c6bfb4');
  rect(-3.2, 12.55, -1.9, 12.75, '#b3aca1');
  g.strokeStyle = 'rgba(80,70,60,0.16)';
  g.lineWidth = 2;
  for (const [a, b] of [[-8.9, -6.9], [-14.9, -13.7], [12.65, 14.3]])
    for (let v = X0; v < X1; v += 1.1) { g.beginPath(); g.moveTo(x(v), z(a)); g.lineTo(x(v), z(b)); g.stroke(); }

  // faixas de gravilha encostadas às empenas
  rect(-3.95, -6.76, -3.3, 12.6, '#bdb6aa');
  rect(3.3, -6.76, 3.95, 12.6, '#bdb6aa');

  // sombra de contacto à volta da casa e do jardim, e por baixo das plantas
  g.save();
  g.shadowColor = 'rgba(35,28,20,0.55)';
  g.shadowBlur = 1.3 * PX;
  g.fillStyle = '#8f8779';
  g.fillRect(x(-3.4), z(-6.8), 6.8 * PX, 19.4 * PX);
  // sombra da casa para o lado oposto ao sol, pintada: calculá-la no terreno pesava em todo o ecrã
  g.shadowBlur = 0.9 * PX;
  g.fillStyle = 'rgba(60,52,40,0.28)';
  g.beginPath();
  [[-3.3, 6.7], [-3.3, -6.8], [1.0, -9.2], [1.0, -6.8], [-3.3, -6.8], [-6.2, -8.6], [-6.2, 4.6]].forEach(([px, pz], i) => (i ? g.lineTo(x(px), z(pz)) : g.moveTo(x(px), z(pz))));
  g.fill();
  g.restore();
  TREES.forEach(([tx, tz, s]) => soft(tx - 0.35 * s, tz - 0.35 * s, 1.7 * s, 0.42));
  SHRUBS.forEach(([sx, sz]) => soft(sx, sz, 0.75, 0.35));

  // as bordas dissolvem-se no fundo da página (dia ou noite)
  g.globalCompositeOperation = 'destination-in';
  g.save();
  g.translate(c.width / 2, c.height / 2);
  g.scale(c.width / 2, c.height / 2);
  const fade = g.createRadialGradient(0, 0, 0.55, 0, 0, 1);
  fade.addColorStop(0, 'rgba(0,0,0,1)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = fade;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
  return c;
}

export function buildSurroundings(scene, { anisotropy = 4 } = {}) {
  const root = new THREE.Group();

  const map = new THREE.CanvasTexture(groundTexture());
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(X1 - X0, Z1 - Z0),
    new THREE.MeshLambertMaterial({ map, transparent: true, depthWrite: false })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set((X0 + X1) / 2, -0.012, (Z0 + Z1) / 2);
  ground.renderOrder = -1;                     // por baixo de todos os outros transparentes
  root.add(ground);

  const lamp = new THREE.MeshLambertMaterial({ color: 0xf3ead8, emissive: 0xffc87a, emissiveIntensity: 0 });
  const mats = {
    trunk: new THREE.MeshLambertMaterial({ color: 0x7a5c43 }),
    leaf: new THREE.MeshLambertMaterial({ color: 0x6f8a55, flatShading: true }),
    leaf2: new THREE.MeshLambertMaterial({ color: 0x8aa066, flatShading: true }),
    pole: new THREE.MeshLambertMaterial({ color: 0x3a3c40 }),
    lamp
  };
  const parts = Object.fromEntries(Object.keys(mats).map(k => [k, []]));
  const put = (k, geo, px, py, pz) => parts[k].push((geo.index ? geo.toNonIndexed() : geo).translate(px, py, pz));
  const blob = (r, squash = 1) => new THREE.IcosahedronGeometry(r, 1).rotateY(rnd() * 6).scale(1, squash, 1);

  TREES.forEach(([tx, tz, s], i) => {
    const k = i % 3 === 1 ? 'leaf2' : 'leaf';
    put('trunk', new THREE.CylinderGeometry(0.09 * s, 0.14 * s, 1.5 * s, 6), tx, 0.75 * s, tz);
    put(k, blob(1.0 * s, 0.9), tx, 2.15 * s, tz);
    put(k, blob(0.68 * s), tx + 0.45 * s, 2.75 * s, tz - 0.2 * s);
    put(k, blob(0.55 * s), tx - 0.5 * s, 2.45 * s, tz + 0.3 * s);
  });
  SHRUBS.forEach(([sx, sz], i) => {
    const r = 0.3 + rnd() * 0.14;
    put(i % 2 ? 'leaf2' : 'leaf', blob(r, 0.75), sx, r * 0.6, sz);
    put(i % 2 ? 'leaf2' : 'leaf', blob(r * 0.65, 0.75), sx + r * 0.8, r * 0.4, sz + r * 0.5);
  });
  LAMPS.forEach(([lx, lz]) => {
    put('pole', new THREE.CylinderGeometry(0.04, 0.06, 2.9, 6), lx, 1.45, lz);
    put('lamp', new THREE.IcosahedronGeometry(0.16, 1), lx, 3.0, lz);
  });

  // sem projetar sombra: o sol vem de +x/+z e escureceriam a casa (a sombra delas está pintada no chão)
  Object.entries(parts).forEach(([k, geos]) => {
    const mesh = new THREE.Mesh(mergeGeometries(geos, false), mats[k]);
    geos.forEach(geo => geo.dispose());
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
  });
  scene.add(root);

  return { setNight(f) { lamp.emissiveIntensity = 2.2 * f; } };
}
