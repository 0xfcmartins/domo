// Condomínio Garden Prestige (modo ambiente): banda de moradias em fila, jardins com muros,
// piscina oval com palmeiras na ponta. Volumes simples, uma malha por material (poucas draw calls).
// A Casa E é a 5.ª a contar da piscina: 4 vizinhas do lado da piscina (-x) e as restantes do outro.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const PITCH = 6.6;            // largura de cada moradia (eixo a eixo)
const ZB = -6.85;             // fachada da rua
const ZF = 6.85;              // fachada do jardim
const ZG = 12.45;             // fim dos jardins
const FH = 3.1;               // piso a piso
const TOP = FH * 3 + 0.25;    // cobertura

export function buildCondo({ poolSide = -1, before = 4, after = 7 } = {}) {
  const parts = new Map();    // material -> geometrias
  const mats = {
    white: new THREE.MeshStandardMaterial({ color: 0xf4f3ef, roughness: 0.6 }),
    sage: new THREE.MeshStandardMaterial({ color: 0xb9c8a7, roughness: 0.9 }),
    groundRender: new THREE.MeshStandardMaterial({ color: 0xd9d8d1, roughness: 0.92 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x55606a, roughness: 0.2, metalness: 0.2 }),
    rail: new THREE.MeshStandardMaterial({ color: 0x1d1f21, roughness: 0.5 }),
    gravel: new THREE.MeshStandardMaterial({ color: 0xbdb2a3, roughness: 1 }),
    grass: new THREE.MeshStandardMaterial({ color: 0x6f8f4a, roughness: 0.95 }),
    lawn: new THREE.MeshStandardMaterial({ color: 0xa89878, roughness: 1 }),   // relvado ainda seco (foto)
    paving: new THREE.MeshStandardMaterial({ color: 0xcfcac2, roughness: 0.9 }),
    road: new THREE.MeshStandardMaterial({ color: 0x8c8a87, roughness: 0.95 }),
    water: new THREE.MeshStandardMaterial({ color: 0x2fa8d8, roughness: 0.08, metalness: 0.1, emissive: 0x0b4f6a, emissiveIntensity: 0.35 }),
    trunk: new THREE.MeshStandardMaterial({ color: 0x8a6a48, roughness: 0.9 }),
    palm: new THREE.MeshStandardMaterial({ color: 0x4f7a3a, roughness: 0.8, side: THREE.DoubleSide })
  };
  const add = (mat, geo) => { if (!parts.has(mat)) parts.set(mat, []); parts.get(mat).push(geo); };
  const box = (mat, w, h, d, x, y, z) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y + h / 2, z);
    add(mat, g);
  };

  // uma moradia em fila (a Casa E fica de fora: já existe ao centro)
  const unit = (cx) => {
    const w = PITCH - 0.3;
    box(mats.groundRender, w, FH, ZF - ZB - 0.6, cx, 0, 0);                          // R/C recuado
    box(mats.sage, w - 0.3, FH * 2, ZF - ZB - 1.4, cx, FH, 0);                      // fachada verde recuada
    for (let f = 1; f <= 2; f++) {
      const y = FH * f;
      [ZF - 0.55, ZB + 0.55].forEach((z, i) => {
        const s = i === 0 ? 1 : -1;
        box(mats.glass, w - 2.6, 2.1, 0.06, cx - 0.5, y + 0.25, z - s * 0.12);       // vãos envidraçados
        box(mats.white, w, 0.2, 1.1, cx, y - 0.05, z + s * 0.0);                   // laje da varanda
        box(mats.rail, w - 0.4, 0.9, 0.04, cx, y + 0.15, z + s * 0.5);             // guarda preta
      });
    }
    box(mats.glass, w - 3.2, 2.2, 0.06, cx - 0.4, 0.2, ZF - 0.27);                 // R/C jardim
    box(mats.rail, 2.6, 2.4, 0.08, cx + 1.2, 0, ZB + 0.27);                         // portão da garagem
    box(mats.gravel, w, 0.12, ZF - ZB, cx, TOP - 0.2, 0);                           // cobertura em gravilha
    box(mats.white, 0.12, 0.25, ZF - ZB, cx + PITCH / 2, TOP - 0.2, 0);             // junta entre coberturas
    // jardim privativo
    box(mats.grass, w, 0.06, ZG - ZF, cx, 0, (ZF + ZG) / 2);
    box(mats.paving, 0.9, 0.07, ZG - ZF, cx + w / 2 - 0.8, 0, (ZF + ZG) / 2);
  };
  // lâminas brancas (empenas) entre moradias: o "quadriculado" branco da fachada
  const fin = (x) => {
    box(mats.white, 0.3, TOP, ZF - ZB + 0.6, x, 0, 0);
    box(mats.sage, 0.18, 1.4, ZG - ZF, x, 0, (ZF + ZG) / 2);                       // muro entre jardins
  };
  const idx = [];
  for (let i = 1; i <= before; i++) idx.push(poolSide * i);
  for (let i = 1; i <= after; i++) idx.push(-poolSide * i);
  idx.forEach(i => unit(i * PITCH));
  const first = Math.min(...idx, 0);
  const last = Math.max(...idx, 0);
  for (let i = first; i <= last + 1; i++) {
    if (i === 0 || i === 1) continue;                                              // empenas da Casa E já existem
    fin((i - 0.5) * PITCH);
  }
  const x0 = (first - 0.5) * PITCH;
  const x1 = (last + 0.5) * PITCH;
  // platibanda branca contínua (bordos da banda)
  box(mats.white, x1 - x0, 0.5, 0.3, (x0 + x1) / 2, TOP - 0.3, ZF + 0.3);
  box(mats.white, x1 - x0, 0.5, 0.3, (x0 + x1) / 2, TOP - 0.3, ZB - 0.3);
  // muro do fundo dos jardins + muros das pontas
  box(mats.sage, x1 - x0 + 0.4, 1.4, 0.2, (x0 + x1) / 2, 0, ZG + 0.1);

  // rua de acesso às garagens + passeio
  box(mats.paving, x1 - x0 + 24, 0.05, 3, (x0 + x1) / 2 + poolSide * 6, 0, ZB - 1.5);
  box(mats.road, x1 - x0 + 30, 0.03, 7, (x0 + x1) / 2 + poolSide * 6, 0, ZB - 6.5);

  // ponta da piscina: relvado, piscina oval, palmeiras, muro curvo
  const px = poolSide < 0 ? x0 - 11 : x1 + 11;
  box(mats.lawn, 20, 0.05, ZG - ZB + 4, px, 0, (ZG + ZB) / 2 + 1);
  box(mats.sage, 0.25, 1.6, ZG - ZB + 4, px + poolSide * 10, 0, (ZG + ZB) / 2 + 1);
  box(mats.sage, 20, 1.6, 0.25, px, 0, ZG + 3);
  const pool = new THREE.Shape();
  const PL = 13;
  const PR = 2.1;
  pool.absarc(0, -PL / 2 + PR, PR, Math.PI, 0, false);
  pool.absarc(0, PL / 2 - PR, PR, 0, Math.PI, false);
  const rim = new THREE.ExtrudeGeometry(pool, { depth: 0.12, bevelEnabled: true, bevelSize: 0.35, bevelThickness: 0.02, bevelSegments: 1, curveSegments: 14 });
  rim.rotateX(-Math.PI / 2);
  rim.translate(px, 0.02, 3);
  add(mats.paving, rim);
  const water = new THREE.ShapeGeometry(pool, 14);
  water.rotateX(-Math.PI / 2);
  water.translate(px, 0.17, 3);
  add(mats.water, water);
  const palm = (x, z, h) => {
    const t = new THREE.CylinderGeometry(0.09, 0.15, h, 6);
    t.translate(x, h / 2, z);
    add(mats.trunk, t);
    for (let k = 0; k < 7; k++) {
      const leaf = new THREE.PlaneGeometry(0.42, 1.7);
      leaf.translate(0, 0.85, 0);
      leaf.rotateX(-1.05);
      leaf.rotateY((k / 7) * Math.PI * 2);
      leaf.translate(x, h, z);
      add(mats.palm, leaf);
    }
  };
  [[-4.2, -1.5, 3.6], [-4.6, 6, 4.1], [4.3, 0, 3.8], [4.1, 8, 3.4], [-1.5, 11.5, 3.9], [3, -5, 3.5]]
    .forEach(([dx, dz, h]) => palm(px + dx, dz, h));

  // chão geral do condomínio (substitui o plinto da maquete)
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(260, 200).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xa69a8f, roughness: 1 })
  );
  ground.position.y = -0.03;
  ground.receiveShadow = true;

  const group = new THREE.Group();
  group.name = 'condominio';
  group.add(ground);
  parts.forEach((geos, mat) => {
    const flat = geos.map(g => (g.index ? g.toNonIndexed() : g));   // caixas indexadas + extrusão não indexada
    const m = new THREE.Mesh(mergeGeometries(flat), mat);
    flat.forEach(g => g.dispose());
    m.receiveShadow = true;
    group.add(m);
    geos.forEach(g => g.dispose());
  });
  group.visible = false;
  // vista de "drone" sobre os jardins, com a piscina à vista
  const view = {
    pos: [poolSide * 34, 44, 50],
    target: [poolSide * 13, 0, 1]
  };
  return { group, view };
}
