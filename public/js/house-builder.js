import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createWoodTexture,
  createMarbleTexture,
  createTileTexture,
  createGrassTexture,
  createSlatTexture,
  createRenderTexture,
  createPorcelainTexture
} from './textures.js';

/*
 * Maquete inspirada nos renders do empreendimento Garden Prestige (Valongo):
 *  - empenas/lâminas laterais brancas e lajes salientes brancas em cada piso
 *  - fachada recuada em verde-oliva escuro com caixilharia preta de vão inteiro
 *  - guardas metálicas pretas de barras verticais, muros baixos em verde-oliva
 *  - interiores: soalho de carvalho quente, painel em nogueira com sanca LED,
 *    mármore claro/preto, cozinha branca sem puxadores, detalhes em dourado.
 */
export function buildHouseScene(scene, { anisotropy = 4 } = {}) {
  const floorGroups = {
    1: new THREE.Group(),
    2: new THREE.Group(),
    3: new THREE.Group()
  };
  const roofGroup = new THREE.Group();
  roofGroup.visible = false;
  scene.add(floorGroups[1], floorGroups[2], floorGroups[3], roofGroup);

  const interactiveMeshes = [];
  const sceneObjects = {};
  const extras = {};                               // detalhes de cada aparelho (ecrã, puxador, globos…)
  const whole = {};                                // aparelhos já montados num grupo (câmaras, wallbox)

  const W = 6.10;   // largura interior
  const L = 13.30;  // profundidade interior
  const H = 1.15;   // altura de corte das paredes exteriores (vista maquete por piso)
  const HE = 1.95;  // altura de corte da fachada traseira
  const IH = 1.35;  // altura de corte das divisórias interiores
  const FH = 3.10;  // pé-direito piso a piso (vista "Todos")
  const RISE = FH / 16;  // 16 degraus por piso
  /*
   * Planta T3XL|C (Mapa de Acabamentos): x = 3.05 - (distância à parede esquerda da planta),
   * z = 6.65 - (distância à fachada do jardim). Escada reta de 16 degraus junto à empena
   * direita da planta, empilhada piso a piso: sobe da frente (z 3.39) para trás (z -0.75).
   */
  const STAIR = { x0: -W / 2, x1: -1.98, zBottom: 3.39, zTop: -0.75 };
  const TREAD = (STAIR.zBottom - STAIR.zTop) / 15;
  const VOID = { x0: -W / 2, x1: STAIR.x1, z0: STAIR.zTop, z1: STAIR.zBottom };  // vão na laje superior

  // Materiais PBR
  const matWall = new THREE.MeshStandardMaterial({ color: 0xf6f6f4, roughness: 0.55 });
  const matFacadeWhite = new THREE.MeshStandardMaterial({ color: 0xfbfbfa, roughness: 0.5 });
  // Cores reais da obra (foto da frente): fachada recuada verde pistácio nos pisos 2/3,
  // R/C em reboco cinza-claro, muros do jardim em reboco cinzento.
  const matOliveWall = new THREE.MeshStandardMaterial({ map: createRenderTexture('#b9c8a7'), roughness: 0.9 });   // verde-sálvia
  const matGroundRender = new THREE.MeshStandardMaterial({ map: createRenderTexture('#dcdcd6'), roughness: 0.92 });
  const matOliveStucco = new THREE.MeshStandardMaterial({ map: createRenderTexture('#c0ccb0'), roughness: 0.95 });   // muros do jardim em sálvia
  // Acabamentos reais (fotos da moradia concluída, 2026): soalho escuro cor nogueira nos pisos 2/3 e escada,
  // porcelânico claro polido no R/C, quartzo branco na cozinha, pedra cinzenta nas varandas.
  const matOakFloor = new THREE.MeshStandardMaterial({
    map: createWoodTexture(['#5b3a26', '#4f3221', '#64412b', '#563723', '#4a2e1e', '#603e28']),
    roughness: 0.38
  });
  const matPorcelain = new THREE.MeshStandardMaterial({ map: createPorcelainTexture(), roughness: 0.12, metalness: 0.0 });
  const matQuartz = new THREE.MeshStandardMaterial({ color: 0xf3f2ef, roughness: 0.22 });
  const matBalconyStone = new THREE.MeshStandardMaterial({ map: createRenderTexture('#6f7173'), roughness: 0.7 });
  const matCeramic = new THREE.MeshStandardMaterial({ map: createTileTexture(), color: 0xe6ded4, roughness: 0.3 });
  const matMarble = new THREE.MeshStandardMaterial({ map: createMarbleTexture(), roughness: 0.16, metalness: 0.05 });
  const matBlackMarble = new THREE.MeshStandardMaterial({
    map: createMarbleTexture({ base: '#17171a', vein: 'rgba(230, 225, 215, 0.55)', fine: 'rgba(200, 160, 90, 0.25)' }),
    roughness: 0.12,
    metalness: 0.05
  });
  const matWalnut = new THREE.MeshStandardMaterial({ color: 0x6b4428, roughness: 0.5 });
  const matWoodPanel = new THREE.MeshStandardMaterial({ map: createWoodTexture(['#6e4428', '#734a2c', '#6a4126', '#764c2e', '#6c4429', '#714729']), roughness: 0.5 });
  const matSofa = new THREE.MeshStandardMaterial({ color: 0xf0ebe3, roughness: 0.9 });
  const matCream = new THREE.MeshStandardMaterial({ color: 0xe9dfd1, roughness: 0.88 });
  const matCushionBrown = new THREE.MeshStandardMaterial({ color: 0x4a3123, roughness: 0.85 });
  const matRug = new THREE.MeshStandardMaterial({ color: 0xddd3c4, roughness: 0.95 });
  const matPillow = new THREE.MeshStandardMaterial({ color: 0xf8f7f4, roughness: 0.8 });
  const matWhiteMatte = new THREE.MeshStandardMaterial({ color: 0xf4f3f0, roughness: 0.4 });
  const matGold = new THREE.MeshStandardMaterial({ color: 0xc9a45c, metalness: 0.9, roughness: 0.28 });
  const matBlackMetal = new THREE.MeshStandardMaterial({ color: 0x16171a, metalness: 0.55, roughness: 0.4 });
  const matSilverMetal = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.75, roughness: 0.25 });
  const matBlackGlass = new THREE.MeshPhysicalMaterial({ color: 0x0f1115, roughness: 0.12, metalness: 0.2, clearcoat: 1.0 });
  // Vidro sem transmission (a transmissão obriga a um render extra da cena — caro em tablets)
  const matClearGlass = new THREE.MeshStandardMaterial({ color: 0xd6e8ee, transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0.1, envMapIntensity: 1.6, depthWrite: false });
  const matGrass = new THREE.MeshStandardMaterial({ map: createGrassTexture(), roughness: 0.9 });

  // Texturas mapeadas em coordenadas do mundo (metros) → escala real e igual em todas as peças
  const worldUV = new Map([[matWoodPanel, 1.6], [matPorcelain, 1.2], [matBalconyStone, 1.5], [matOliveWall, 1.5], [matGroundRender, 1.5], [matOliveStucco, 1.5], [matOakFloor, 1.6], [matCeramic, 1.2], [matMarble, 1.4], [matBlackMarble, 1.0], [matGrass, 2.0]]);
  worldUV.forEach((_, m) => {
    m.map.wrapS = m.map.wrapT = THREE.RepeatWrapping;
    m.map.repeat.set(1, 1);
    m.map.anisotropy = anisotropy;
    m.map.needsUpdate = true;
  });
  const matPaving = new THREE.MeshStandardMaterial({ color: 0xd9d6cf, roughness: 0.8 });
  const matGarage = new THREE.MeshStandardMaterial({ color: 0x5a5c60, roughness: 0.8 });
  const matGarageGate = new THREE.MeshStandardMaterial({ map: createSlatTexture(), roughness: 0.6, metalness: 0.3 });
  // Estores exteriores: alumínio lacado cinza-antracite claro (menos pesado que o preto dos caixilhos)
  const matBlind = new THREE.MeshStandardMaterial({
    map: createSlatTexture({ base: '#5d6168', slat: '#7d828a', highlight: 'rgba(255,255,255,0.18)' }),
    roughness: 0.5,
    metalness: 0.35
  });
  const matSolarPanel = new THREE.MeshPhysicalMaterial({ color: 0x172554, metalness: 0.6, roughness: 0.18, clearcoat: 0.9 });
  const matWarmLed = new THREE.MeshStandardMaterial({ color: 0xffe2b0, emissive: 0xffd08a, emissiveIntensity: 1.4 });
  // Empena semitransparente da vista "Todos" (deixa ver o interior)
  const matGhost = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, transparent: true, opacity: 0.14, depthWrite: false });

  function addBox(group, w, h, d, x, y, z, mat) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  }

  function addCylinder(group, r, h, x, y, z, mat, sx = 1, sz = 1) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 40), mat);
    m.position.set(x, y, z);
    m.scale.set(sx, 1, sz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  }

  /**
   * Parede de fachada ao longo de X (em z), com vãos recortados.
   * openings: [{ x0, x1, y0, y1 }] — o resto da parede é preenchido até à altura h.
   */
  function addFacadeWall(group, z, h, openings, mat = matOliveWall, t = 0.22) {
    // entre as faces interiores das lâminas: sem faces coplanares com elas (evita "z-fighting" a piscar)
    const xMin = -W / 2;
    const xMax = W / 2;
    const cuts = [xMin, xMax];
    openings.forEach(o => cuts.push(o.x0, o.x1));
    const xs = [...new Set(cuts)].sort((a, b) => a - b);
    for (let i = 0; i < xs.length - 1; i++) {
      const a = xs[i];
      const b = xs[i + 1];
      if (b - a < 0.001) continue;
      const mid = (a + b) / 2;
      const o = openings.find(op => mid > op.x0 && mid < op.x1);
      const spans = o ? [[0, o.y0], [o.y1, h]] : [[0, h]];
      spans.forEach(([y0, y1]) => {
        if (y1 - y0 > 0.01) addBox(group, b - a, y1 - y0, t, mid, (y0 + y1) / 2, z, mat);
      });
    }
  }

  /**
   * Envolvente exterior de um piso em duas versões:
   *  - cut:  paredes cortadas (vista de um piso, deixa ver o interior)
   *  - full: paredes à altura real com a empena esquerda semitransparente (vista "Todos")
   * Empenas laterais brancas (lâminas) prolongam-se até às varandas nos pisos superiores.
   */
  function buildExterior(group, { front, back, finLength = L, frontExtras, fullExtras, cutExtras, facadeMat = matOliveWall }) {
    const cut = new THREE.Group();
    const full = new THREE.Group();
    cut.userData.bakeRoot = true;
    full.userData.bakeRoot = true;
    full.visible = false;
    group.add(cut, full);
    // as lâminas cobrem também a espessura das fachadas (cantos fechados, sem sobreposição coplanar)
    finLength = Math.max(finLength, L + 0.44);

    addBox(cut, 0.22, H, finLength, -W / 2 - 0.11, H / 2, 0, matFacadeWhite);
    addBox(cut, 0.22, H, finLength, W / 2 + 0.11, H / 2, 0, matFacadeWhite);
    addFacadeWall(cut, L / 2 + 0.11, H, front, facadeMat);
    addFacadeWall(cut, -L / 2 - 0.11, HE, back, facadeMat);

    const ghost = addBox(full, 0.22, FH, finLength, -W / 2 - 0.11, FH / 2, 0, matGhost);
    ghost.castShadow = false;
    addBox(full, 0.22, FH, finLength, W / 2 + 0.11, FH / 2, 0, matFacadeWhite);
    addFacadeWall(full, L / 2 + 0.11, FH, front, facadeMat);
    addFacadeWall(full, -L / 2 - 0.11, FH, back, facadeMat);

    if (cutExtras) cutExtras(cut);
    if (fullExtras) fullExtras(full);
    if (frontExtras) frontExtras(group);
    return { cut, full };
  }

  // Intervalos [a0,a1] menos os vãos (portas)
  function subtractGaps(a0, a1, gaps) {
    const out = [];
    let cur = a0;
    [...gaps].sort((g, h) => g[0] - h[0]).forEach(([g0, g1]) => {
      if (g0 > cur) out.push([cur, Math.min(g0, a1)]);
      cur = Math.max(cur, g1);
    });
    if (cur < a1) out.push([cur, a1]);
    return out.filter(([a, b]) => b - a > 0.02);
  }

  // Divisória interior: axis 'x' = parede com x constante (corre ao longo de z); 'z' = z constante
  function partition(group, axis, c, a0, a1, gaps = [], h = IH, mat = matWall) {
    subtractGaps(a0, a1, gaps).forEach(([s, e]) => {
      if (axis === 'x') addBox(group, 0.12, h, e - s, c, h / 2, (s + e) / 2, mat);
      else addBox(group, e - s, h, 0.12, (s + e) / 2, h / 2, c, mat);
    });
  }

  // Laje em soalho, opcionalmente com o vão da escada
  function addFloorSlab(group, withVoid) {
    if (!withVoid) {
      addBox(group, W, 0.12, L, 0, 0.06, 0, matOakFloor);
      return;
    }
    const zA = -L / 2;
    const zB = L / 2;
    addBox(group, W, 0.12, VOID.z0 - zA, 0, 0.06, (zA + VOID.z0) / 2, matOakFloor);
    addBox(group, W, 0.12, zB - VOID.z1, 0, 0.06, (VOID.z1 + zB) / 2, matOakFloor);
    addBox(group, W / 2 - VOID.x1, 0.12, VOID.z1 - VOID.z0, (VOID.x1 + W / 2) / 2, 0.06, (VOID.z0 + VOID.z1) / 2, matOakFloor);
  }

  // Guarda em vidro com corrimão preto
  function addGlassGuard(group, axis, c, a0, a1) {
    const len = a1 - a0;
    const mid = (a0 + a1) / 2;
    if (axis === 'x') {
      addBox(group, 0.03, 0.95, len, c, 0.60, mid, matClearGlass);
      addBox(group, 0.05, 0.04, len, c, 1.08, mid, matBlackMetal);
    } else {
      addBox(group, len, 0.95, 0.03, mid, 0.60, c, matClearGlass);
      addBox(group, len, 0.04, 0.05, mid, 1.08, c, matBlackMetal);
    }
  }

  // Escada reta (16 espelhos) para o piso de cima, fechada entre a empena e a parede da escada
  // (fotos da obra): cobertores e espelhos em nogueira, rodapé branco recortado em degraus dos dois
  // lados e, na empena (à esquerda de quem sobe), corrimão branco embutido com fita LED por baixo
  // que ilumina a parede. `ext`: a luz na parede vai para as paredes inteiras (ext.full); o corrimão
  // fica sempre, também na vista de piso (ver a nota junto ao corrimão).
  const matStairGlow = new THREE.MeshBasicMaterial({
    color: 0xffe7bf, transparent: true, depthWrite: false, opacity: 0.55,
    side: THREE.DoubleSide,                        // vê-se de fora, através da empena fantasma da vista Casa
    map: (() => {
      const c = document.createElement('canvas');
      c.width = 4; c.height = 64;
      const g = c.getContext('2d');
      const gr = g.createLinearGradient(0, 0, 0, 64);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.35, 'rgba(255,255,255,0.35)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 4, 64);
      return new THREE.CanvasTexture(c);
    })()
  });
  matStairGlow.userData.ro = -1.9;                 // desenhada depois da empena fantasma (RO_GLOW em app.js)
  const matLedStrip = new THREE.MeshStandardMaterial({ color: 0xfff4e0, emissive: 0xffe2b0, emissiveIntensity: 1.1, roughness: 0.6 });
  function addStraightStair(group, ext) {
    const w = STAIR.x1 - STAIR.x0;
    const x = (STAIR.x0 + STAIR.x1) / 2;
    const SK_H = 0.07;                                // altura do rodapé acima do degrau
    const SK_T = 0.012;                               // saliência do rodapé
    const skirtX = [STAIR.x0 + SK_T / 2, STAIR.x1 - 0.06 - SK_T / 2];   // empena | parede da escada
    for (let i = 0; i < 15; i++) {
      const top = (i + 1) * RISE;
      const z = STAIR.zBottom - i * TREAD - TREAD / 2;
      const zr = z + TREAD / 2;                       // face do espelho
      addBox(group, w - 0.04, 0.05, TREAD + 0.02, x, top - 0.025, z, matOakFloor);
      addBox(group, w - 0.06, RISE - 0.05, 0.03, x, top - 0.05 - (RISE - 0.05) / 2, zr - 0.005, matOakFloor);
      skirtX.forEach(sx => {
        addBox(group, SK_T, SK_H, TREAD, sx, top + SK_H / 2, z, matWall);                    // ao longo do cobertor
        addBox(group, SK_T, RISE + SK_H, SK_H, sx, top - RISE + (RISE + SK_H) / 2, zr + SK_H / 2, matWall);   // ao longo do espelho
      });
    }

    // Corrimão: segue a linha dos focinhos a 0,90 m, do 1.º ao último degrau. Fica sempre (na vista
    // de piso lê-se como o corrimão da escada); a luz na parede só com as paredes inteiras (ext.full),
    // porque acima do corte de 1,15 m não há parede para iluminar
    const slope = Math.atan2(RISE, TREAD);
    const railX = STAIR.x0 + 0.035;
    const railY = z => 0.90 + RISE + (STAIR.zBottom - z) / TREAD * RISE;   // a meio da secção
    const z0 = STAIR.zBottom - 0.15;
    const z1 = STAIR.zTop + 0.25;
    const len = (z0 - z1) / Math.cos(slope);
    const zm = (z0 + z1) / 2;
    const rail = addBox(group, 0.07, 0.10, len, railX, railY(zm), zm, matWall);
    rail.rotation.x = slope;
    const led = addBox(group, 0.03, 0.008, len, railX, railY(zm) - 0.054, zm, matLedStrip);
    led.rotation.x = slope;
    led.castShadow = false;
    if (!ext) return;
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), matStairGlow);
    const pos = glow.geometry.attributes.position;
    const gx = STAIR.x0 + 0.004;
    const gTop = z => railY(z) - 0.06;
    // cantos: cima-esq., cima-dir., baixo-esq., baixo-dir. (virado para dentro, +x)
    [[z0, gTop(z0)], [z1, gTop(z1)], [z0, gTop(z0) - 0.5], [z1, gTop(z1) - 0.5]].forEach(([zz, yy], k) => pos.setXYZ(k, gx, yy, zz));
    pos.needsUpdate = true;
    glow.geometry.computeVertexNormals();
    glow.geometry.computeBoundingSphere();
    glow.castShadow = false;
    glow.receiveShadow = false;
    ext.full.add(glow);
  }

  // Laje saliente branca (faixa horizontal característica da fachada)
  function addSlabEdge(group, z) {
    addBox(group, W + 0.54, 0.34, 0.26, 0, -0.10, z, matFacadeWhite);
  }

  function addSlidingWindow(group, w, h, x, y, z, panels = 3) {
    addBox(group, w, 0.05, 0.10, x, y + h / 2, z, matBlackMetal);
    addBox(group, w, 0.05, 0.10, x, y - h / 2, z, matBlackMetal);
    for (let i = 0; i <= panels; i++) {
      const px = x - w / 2 + (w / panels) * i;
      addBox(group, 0.05, h, 0.10, px, y, z, matBlackMetal);
    }
    addBox(group, w - 0.06, h - 0.06, 0.02, x, y, z, matClearGlass);
  }

  // Guarda preta de barras verticais (como nos renders)
  function addBalconyRailing(group, w, x, z) {
    addBox(group, w, 0.04, 0.05, x, 1.00, z, matBlackMetal);
    addBox(group, w, 0.03, 0.03, x, 0.10, z, matBlackMetal);
    const bars = Math.floor(w / 0.11);
    for (let i = 0; i <= bars; i++) {
      const bx = x - w / 2 + (w / bars) * i;
      addBox(group, 0.018, 0.90, 0.018, bx, 0.55, z, matBlackMetal);
    }
  }

  // Mesa com tampo + pernas douradas
  function addTable(group, w, d, x, z, topMat, h = 0.76) {
    addBox(group, w, 0.05, d, x, h, z, topMat);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
      addBox(group, 0.04, h - 0.03, 0.04, x + sx * (w / 2 - 0.1), (h - 0.03) / 2, z + sz * (d / 2 - 0.1), matGold);
    });
  }

  // Cadeira estofada creme com base dourada (sala de jantar dos renders)
  function addChair(group, x, z, facing) {
    const c = new THREE.Group();
    c.position.set(x, 0, z);
    c.rotation.y = facing;
    addBox(c, 0.46, 0.08, 0.46, 0, 0.46, 0, matCream);
    addBox(c, 0.46, 0.38, 0.08, 0, 0.68, -0.20, matCream);
    addBox(c, 0.42, 0.02, 0.02, 0, 0.02, 0.18, matGold);
    addBox(c, 0.42, 0.02, 0.02, 0, 0.02, -0.18, matGold);
    addBox(c, 0.02, 0.44, 0.02, -0.2, 0.23, 0.18, matGold);
    addBox(c, 0.02, 0.44, 0.02, 0.2, 0.23, 0.18, matGold);
    addBox(c, 0.02, 0.44, 0.02, -0.2, 0.23, -0.18, matGold);
    addBox(c, 0.02, 0.44, 0.02, 0.2, 0.23, -0.18, matGold);
    group.add(c);
  }

  function addBarStool(group, x, z) {
    addCylinder(group, 0.02, 0.66, x, 0.33, z, matGold);
    addCylinder(group, 0.16, 0.01, x, 0.01, z, matGold);
    addCylinder(group, 0.20, 0.08, x, 0.70, z, matCream);
    addBox(group, 0.36, 0.22, 0.05, x + 0.17, 0.85, z, matCream).rotation.y = Math.PI / 2;
  }

  // Lustre decorativo dourado tipo "sputnik linear" (sem ponto de luz)
  function addChandelier(group, x, y, z, len = 1.0) {
    addBox(group, 0.03, 0.03, len, x, y, z, matGold);
    for (let i = 0; i < 6; i++) {
      const bz = z - len / 2 + (len / 5) * i;
      const s = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 12), matWarmLed);
      s.position.set(x + (i % 2 ? 0.14 : -0.14), y - 0.02, bz);
      group.add(s);
      addBox(group, 0.28, 0.012, 0.012, x, y, bz, matGold);
    }
  }

  // Móvel de WC suspenso branco + lavatório de pousar + torneira preta
  function addVanity(group, x, z, w = 0.9, rotY = 0) {
    const v = new THREE.Group();
    v.position.set(x, 0, z);
    v.rotation.y = rotY;
    addBox(v, w, 0.36, 0.46, 0, 0.62, 0, matWhiteMatte);
    addBox(v, w + 0.02, 0.03, 0.48, 0, 0.815, 0, matQuartz);
    addCylinder(v, 0.17, 0.12, 0, 0.89, 0.02, matPillow);
    addBox(v, 0.02, 0.22, 0.02, 0, 0.94, -0.18, matBlackMetal);
    addBox(v, 0.02, 0.02, 0.12, 0, 1.05, -0.13, matBlackMetal);
    group.add(v);
  }

  // Duche com vidro de perfis pretos
  function addShowerGlass(group, w, x, z, alongX = true) {
    const gw = alongX ? w : 0.03;
    const gd = alongX ? 0.03 : w;
    addBox(group, gw, 1.25, gd, x, 0.78, z, matClearGlass);
    addBox(group, alongX ? w : 0.035, 0.035, alongX ? 0.035 : w, x, 1.41, z, matBlackMetal);
    const ex = alongX ? w / 2 : 0;
    const ez = alongX ? 0 : w / 2;
    addBox(group, 0.035, 1.25, 0.035, x - ex, 0.78, z - ez, matBlackMetal);
    addBox(group, 0.035, 1.25, 0.035, x + ex, 0.78, z + ez, matBlackMetal);
  }

  function addLight(group, key, x, y, z, colorHex, w = 0.26, h = 0.26, d = 0.26, intensity = 4.2) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshStandardMaterial({ color: colorHex, emissive: colorHex, emissiveIntensity: 1.8 })
    );
    mesh.position.set(x, y, z);
    mesh.userData.key = key;
    interactiveMeshes.push(mesh);

    const light = new THREE.PointLight(colorHex, intensity, 9.0);
    light.position.set(x, y - 0.15, z);
    group.add(mesh, light);
    sceneObjects[key] = { mesh, light, baseIntensity: intensity };
  }

  // Um dispositivo pode comandar vários estores (divisões com 2 vãos): cada chamada acrescenta uma parte
  function addBlind(group, key, w, h, x, y, z, mat = matBlind) {
    const mesh = addBox(group, w, h, 0.06, x, y, z, mat);
    mesh.userData.key = key;
    interactiveMeshes.push(mesh);
    const part = { mesh, baseH: h, baseY: y };
    if (!sceneObjects[key]) sceneObjects[key] = { mesh, parts: [] };
    sceneObjects[key].parts.push(part);
  }

  // Âncora de dispositivo real (SmartThings): torna a peça clicável e dá-lhe posição para a câmara/etiquetas
  function anchor(key, mesh) {
    mesh.userData.key = key;
    interactiveMeshes.push(mesh);
    sceneObjects[key] = Object.assign(sceneObjects[key] || {}, { mesh });
    return mesh;
  }
  function addCamera(group, key, x, y, z, rotY = 0) {
    const cam = new THREE.Group();
    cam.position.set(x, y, z);
    cam.rotation.y = rotY;
    const body = addBox(cam, 0.12, 0.12, 0.16, 0, 0, 0, matWhiteMatte);
    addCylinder(cam, 0.035, 0.02, 0, 0, 0.09, matBlackGlass).rotation.x = Math.PI / 2;
    group.add(cam);
    anchor(key, body);
    whole[key] = cam;
  }

  // Cortinado em onda (S): plano com dobras sinusoidais, preso a um bordo. A app anima a largura
  // (aberto = franzido junto ao bordo, fechado = estendido) e a profundidade das dobras.
  // panels: [bordoX, sentido (+1/-1), larguraAberta, larguraFechada]
  const waveGeo = (() => {
    const g = new THREE.PlaneGeometry(1, 2.30, 64, 1);
    g.translate(0.5, 0, 0);                     // x de 0 (bordo preso) a 1 (bordo livre)
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * Math.PI * 2 * 7) * 0.5);
    g.computeVertexNormals();
    return g;
  })();
  function addWaveCurtains(group, key, panels, z, mat) {
    const list = panels.map(([edge, dir, openW, closedW]) => {
      const m = new THREE.Mesh(waveGeo, mat);
      m.position.set(edge, 1.20, z);
      m.userData = { key, openW, closedW, dir };
      m.scale.set(openW * dir, 1, 0.09);        // começa aberto; a app ajusta ao estado
      m.castShadow = false;
      group.add(m);
      interactiveMeshes.push(m);
      return m;
    });
    sceneObjects[key] = Object.assign(sceneObjects[key] || {}, { mesh: list[0], panels: list, curtainT: 1 });
  }
  function addAC(group, key, x, y, z, rotY) {
    const mesh = addBox(group, 0.95, 0.28, 0.22, x, y, z, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25 }));
    mesh.rotation.y = rotY;
    mesh.userData.key = key;
    interactiveMeshes.push(mesh);
    sceneObjects[key] = { mesh };
  }

  // ===========================================================================
  // Vãos (planta T3XL|C + renders): caixilharia preta de piso a teto (2,20 m)
  // ===========================================================================
  const VH = 2.20;
  const ZF = L / 2 + 0.11;    // plano da fachada do jardim
  const ZB = -L / 2 - 0.11;   // plano da fachada da rua
  const op = (x0, x1, y1 = VH + 0.02, y0 = 0) => ({ x0, x1, y0, y1 });
  function addGlazing(group, x0, x1, z, panels = 2, h = VH) {
    addSlidingWindow(group, x1 - x0, h, (x0 + x1) / 2, h / 2 + 0.02, z, panels);
  }
  function addOpeningBlind(group, key, x0, x1, z, h = VH, mat) {
    addBlind(group, key, x1 - x0, h, (x0 + x1) / 2, h / 2 + 0.02, z, mat);
  }

  // ===========================================================================
  // PISO 1 (R/C): Hall · Sala Comum 27 m² · WC · Garagem 42 m² · Jardim 35 m²
  //  (+z = jardim/sul, -z = rua/portão; escada junto à empena x = -3.05)
  // ===========================================================================
  const p1 = floorGroups[1];
  const ext1 = buildExterior(p1, {
    facadeMat: matGroundRender,
    front: [op(-0.15, 3.05), op(-1.95, -0.85), op(-3.05, -1.95)],  // envidraçado sala 3,20 · vidro fixo 1,10 · porta 1,10
    back: [op(-2.0, 2.0, 2.30)],                         // portão da garagem 4,00
  });
  // Porta de entrada em preto (painel opaco) à esquerda + vidro fixo à direita (fotos da obra)
  const matDoorBlack = new THREE.MeshStandardMaterial({ color: 0x1a1b1d, roughness: 0.45, metalness: 0.3 });
  anchor('porta_entrada', addBox(p1, 1.10, VH, 0.07, -2.50, VH / 2 + 0.02, ZF, matDoorBlack));   // fechadura inteligente
  extras.porta_entrada = [addBox(p1, 0.035, 1.10, 0.05, -2.06, 1.05, ZF + 0.07, matSilverMetal)];  // puxador vertical inox
  // Portão do jardim em preto, painel liso (cheio), na abertura do muro junto ao caminho
  const gateX0 = -W / 2;
  const gateX1 = -1.98;
  addBox(p1, gateX1 - gateX0 - 0.02, 0.98, 0.06, (gateX0 + gateX1) / 2, 0.51, 12.51, matDoorBlack);
  addBox(p1, 0.03, 0.30, 0.04, gateX1 - 0.12, 0.62, 12.56, matSilverMetal);   // puxador
  addGlazing(p1, -0.15, 3.05, ZF, 3);
  addGlazing(p1, -1.95, -0.85, ZF, 1);   // painel fixo envidraçado ao lado da porta (foto da obra)

  // Jardim privativo 6,10 × 5,75: relva e caminho até à porta, muros em sálvia
  addBox(p1, 1.10, 0.10, 5.75, -2.50, 0.05, 9.52, matPaving);
  addBox(p1, 5.00, 0.08, 5.75, 0.55, 0.04, 9.52, matGrass);
  addBox(p1, 0.22, 1.60, 5.97, -W / 2 - 0.11, 0.80, 9.52, matOliveStucco);   // muros laterais 1,60 (foto da obra)
  addBox(p1, 0.22, 1.60, 5.97, W / 2 + 0.11, 0.80, 9.52, matOliveStucco);
  addBox(p1, 5.22, 1.00, 0.22, 0.63, 0.50, 12.51, matOliveStucco);   // muro com portão no caminho
  addBox(p1, 0.12, 0.20, 0.30, -3.10, 0.95, 12.51, matWarmLed);
  addBox(p1, W + 0.54, 0.22, 1.10, 0, 2.43, ZB - 0.44, matFacadeWhite);  // pala sobre o portão

  // Pavimentos: sala/hall em soalho (6,30 m), garagem (7,00 m)
  const zGar = 0.19;
  addBox(p1, W, 0.12, zGar + L / 2, 0, 0.06, (-L / 2 + zGar) / 2, matGarage);
  addBox(p1, W, 0.12, L / 2 - zGar, 0, 0.06, (zGar + L / 2) / 2, matPorcelain);

  // Divisórias
  partition(p1, 'z', zGar, -1.98, W / 2, [[1.50, 2.29], [-1.84, -1.04]]);    // sala | WC + garagem (2 portas)
  partition(p1, 'x', STAIR.x1, STAIR.zTop, STAIR.zBottom);                    // parede da escada
  partition(p1, 'x', 0.89, -0.91, zGar);                                      // WC
  partition(p1, 'z', -0.91, 0.89, W / 2);
  // Roupeiros revestidos a nogueira entre hall e sala (0,70 m), sem puxadores — como nas fotos
  addBox(p1, 0.70, 2.40, 1.74, -0.52, 1.20, 5.78, matWoodPanel);
  addBox(p1, 0.64, 2.40, 1.15, -0.49, 1.20, 4.27, matWoodPanel);

  addStraightStair(p1, ext1);

  // WC (2,10 × 1,00): base de duche, sanita, lavatório suspenso
  addBox(p1, 2.16, 0.02, 1.10, 1.97, 0.13, -0.36, matCeramic);
  addBox(p1, 0.70, 0.06, 1.00, 2.70, 0.16, -0.39, matCeramic);
  addShowerGlass(p1, 1.00, 2.35, -0.39, false);
  addBox(p1, 0.48, 0.42, 0.38, 1.15, 0.33, -0.25, matPillow);
  addVanity(p1, 1.80, -0.68, 0.55, 0);

  // Garagem 2 lugares (vazia) + carregador VE
  [-1.20, 1.20].forEach(px => addBox(p1, 2.4, 0.005, 5.20, px, 0.125, -3.80, new THREE.MeshStandardMaterial({ color: 0x6a6c70, roughness: 0.85 })));
  // Wallbox premium para o EQE: corpo preto lacado, frente em vidro, faixa LED de estado, cabo enrolado
  {
    const wb = new THREE.Group();
    wb.position.set(W / 2 - 0.08, 0, -3.60);
    wb.rotation.y = -Math.PI / 2;                                    // frente virada para o interior da garagem
    const matGloss = new THREE.MeshPhysicalMaterial({ color: 0x111214, roughness: 0.22, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08 });
    const body = addBox(wb, 0.30, 0.46, 0.11, 0, 1.12, 0.055, matGloss);
    addBox(wb, 0.27, 0.42, 0.012, 0, 1.12, 0.115, new THREE.MeshPhysicalMaterial({ color: 0x1b1d21, roughness: 0.05, metalness: 0.2, clearcoat: 1 }));
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.30, 0.01), new THREE.MeshStandardMaterial({ color: 0xbfe59a, emissive: 0xbfe59a, emissiveIntensity: 2.2 }));
    led.position.set(0.10, 1.12, 0.124);
    wb.add(led);
    addBox(wb, 0.08, 0.05, 0.06, -0.06, 0.88, 0.09, matGloss);       // tomada / pistola
    // suporte e cabo enrolado
    addBox(wb, 0.16, 0.03, 0.10, 0, 0.72, 0.05, matSilverMetal);
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.016, 8, 32), matBlackMetal);
    coil.position.set(0, 0.60, 0.07);
    coil.castShadow = true;
    wb.add(coil);
    const coil2 = coil.clone();
    coil2.position.z = 0.10;
    coil2.scale.setScalar(0.92);
    wb.add(coil2);
    p1.add(wb);
    anchor('wallbox_eqe', body);
    whole.wallbox_eqe = wb;
    sceneObjects.wallbox_eqe.led = led;
  }
  // Fox-ESS EP12 (bateria da casa) na garagem, junto ao carregador
  anchor('bateria_ep12', addBox(p1, 0.20, 1.00, 0.60, W / 2 - 0.13, 0.62, -2.60, new THREE.MeshStandardMaterial({ color: 0xd9dadc, roughness: 0.4, metalness: 0.1 })));
  addCamera(p1, 'camara_entrada', 2.92, 1.72, 12.30, Math.PI);                              // câmara do jardim

  addLight(p1, 'luz_sala_rc', 1.2, 1.95, 3.4, 0xffdca8);
  addLight(p1, 'luz_wc_rc', 1.95, 1.75, -0.36, 0xfff3d6, 0.20, 0.08, 0.20, 2.8);
  addOpeningBlind(p1, 'estore_rc', -0.15, 3.05, ZF + 0.12);
  addBlind(p1, 'portao_garagem', 4.00, 2.28, 0, 1.16, ZB, matGarageGate);

  // ===========================================================================
  // PISO 2: Sala Comum 47 m² (sala + jantar) · Cozinha 16 m² · IS · Lavandaria 5,7 m²
  // ===========================================================================
  const p2 = floorGroups[2];
  const ext2 = buildExterior(p2, {
    finLength: L + 2.3,
    front: [op(-0.15, 3.05), op(-3.05, -1.95)],   // 3,20 sala + 1,10 junto à escada
    back: [op(-0.15, 3.05), op(-3.05, -1.95)]     // 3,20 cozinha + 1,10 lavandaria
  });
  addGlazing(p2, -0.15, 3.05, ZF, 3);
  addGlazing(p2, -3.05, -1.95, ZF, 1);
  addGlazing(p2, -0.15, 3.05, ZB, 3);
  addGlazing(p2, -3.05, -1.95, ZB, 1);
  addFloorSlab(p2, true);
  addBox(p2, W, 0.14, 1.00, 0, 0.07, 7.15, matBalconyStone);
  addBox(p2, W, 0.14, 1.00, 0, 0.07, -7.15, matBalconyStone);
  addSlabEdge(p2, 7.78);
  addSlabEdge(p2, -7.78);
  addBalconyRailing(p2, W, 0, 7.60);
  addBalconyRailing(p2, W, 0, -7.60);

  addStraightStair(p2, ext2);
  // Parede da escada revestida a nogueira, alta (peça de destaque da sala, como na referência)
  partition(p2, 'x', STAIR.x1, -0.35, 3.55, [], 2.60, matWoodPanel);

  // Bloco de serviços (traseira, lado da escada): IS + corredor + lavandaria
  partition(p2, 'x', -0.82, -L / 2, -1.75);                                     // cozinha | IS + lavandaria
  partition(p2, 'z', -1.75, -W / 2, -0.82, [[-2.90, -2.10]]);                   // porta do corredor
  partition(p2, 'x', -1.95, -4.20, -1.75, [[-3.35, -2.65]]);                    // IS | corredor
  partition(p2, 'z', -4.20, -W / 2, -0.82, [[-2.76, -2.08]]);                   // lavandaria
  // IS (1,04 × 2,35)
  addBox(p2, 1.12, 0.02, 2.40, -1.38, 0.13, -2.98, matCeramic);
  addBox(p2, 0.38, 0.42, 0.48, -1.40, 0.33, -2.15, matPillow);
  addVanity(p2, -1.06, -3.70, 0.50, -Math.PI / 2);
  // Lavandaria: tanque, máquina de lavar, máquina de secar, bomba de calor AQS
  addBox(p2, 2.22, 0.02, 2.40, -1.94, 0.13, -5.43, matCeramic);
  addBox(p2, 0.60, 0.85, 0.55, -1.15, 0.47, -4.55, matWhiteMatte);
  addBox(p2, 0.45, 0.10, 0.40, -1.15, 0.85, -4.55, matPillow);
  anchor('maquina_roupa', addBox(p2, 0.60, 0.85, 0.60, -1.15, 0.47, -5.15, matPillow));        // Bespoke AI lavar
  anchor('maquina_secar', addBox(p2, 0.60, 0.85, 0.60, -1.15, 0.47, -5.75, matSilverMetal));   // Bespoke AI secar
  anchor('bomba_calor_aqs', addCylinder(p2, 0.28, 1.70, -1.15, 0.97, -6.30, matPillow));   // Ecoforest AQS
  // Petkit Pura Max 2 (caixa de areia automática) + câmara Pet Care
  anchor('petkit', addCylinder(p2, 0.30, 0.60, -2.55, 0.43, -5.65, matWhiteMatte));
  extras.petkit = [addCylinder(p2, 0.2, 0.02, -2.55, 0.48, -5.34, matBlackGlass)];
  extras.petkit[0].rotation.x = Math.PI / 2;
  addCamera(p2, 'camara_petcare', -1.15, 1.00, -5.15, -Math.PI / 2);

  // Sala (frente): TV na empena, sofá em L cinzento-claro, mesas de centro redondas sobrepostas
  const matSofaGrey = new THREE.MeshStandardMaterial({ color: 0xe2d9ca, roughness: 0.95 });   // creme (fotos 12/2026)
  const matThrow = new THREE.MeshStandardMaterial({ color: 0x8d8780, roughness: 0.95 });
  const matStone = new THREE.MeshStandardMaterial({ color: 0xcfc9c0, roughness: 0.6 });
  const matBronze = new THREE.MeshStandardMaterial({ color: 0x6f665c, roughness: 0.45, metalness: 0.5 });
  // Sala: TV Samsung 85" suspensa na parede (sem painel) + móvel suspenso por baixo
  anchor('tv_sala', addBox(p2, 0.035, 1.09, 1.89, W / 2 - 0.035, 1.38, 4.05, matBlackGlass.clone()));   // TV 85" (1,89 × 1,09 m)
  extras.tv_sala = [addBox(p2, 0.01, 1.05, 1.85, W / 2 - 0.055, 1.38, 4.05, new THREE.MeshStandardMaterial({ color: 0x0a0b0d, roughness: 0.08, metalness: 0.2 }))];
  addBox(p2, 0.40, 0.30, 2.40, W / 2 - 0.21, 0.47, 4.05, matWalnut);                   // móvel suspenso
  // Sofá em L cinzento-claro, tapete e mesas de centro (como antes)
  // tapete creme com manchas verde-sálvia (foto da sala, 12/2026)
  const matRugSala = new THREE.MeshStandardMaterial({
    map: createMarbleTexture({ base: '#e6dfd2', vein: 'rgba(86, 102, 72, 0.9)', fine: 'rgba(120, 132, 100, 0.45)' }),
    roughness: 0.97
  });
  addBox(p2, 3.10, 0.02, 3.10, 1.15, 0.13, 3.75, matRugSala);
  addBox(p2, 0.96, 0.42, 3.50, -0.37, 0.35, 3.60, matSofaGrey);           // sofá principal
  addBox(p2, 0.22, 0.40, 3.50, -0.76, 0.74, 3.60, matSofaGrey);           // costas
  addBox(p2, 0.96, 0.26, 0.22, -0.37, 0.69, 5.24, matSofaGrey);           // braço
  addBox(p2, 1.05, 0.42, 0.96, 0.60, 0.35, 2.33, matSofaGrey);            // chaise
  [2.55, 3.25, 3.95, 4.65].forEach(pz => addBox(p2, 0.16, 0.36, 0.48, -0.56, 0.75, pz, matSofaGrey));
  addBox(p2, 0.14, 0.30, 0.42, -0.56, 0.72, 4.30, matThrow);              // almofada escura
  addBox(p2, 0.55, 0.03, 0.70, 0.55, 0.58, 2.45, matThrow);               // manta
  // mesas de centro (fotos): alta com tampo branco e pés dourados cruzados, baixa em nogueira
  addCylinder(p2, 0.42, 0.04, 1.30, 0.46, 4.05, matMarble);
  [0, Math.PI / 3, (2 * Math.PI) / 3].forEach(a => {
    const leg = addBox(p2, 0.74, 0.02, 0.02, 1.30, 0.44, 4.05, matGold);   // aro sob o tampo
    leg.rotation.y = a;
  });
  [0.3, 2.4, 4.5].forEach(a => addBox(p2, 0.02, 0.32, 0.02, 1.30 + Math.cos(a) * 0.36, 0.28, 4.05 + Math.sin(a) * 0.36, matGold));
  addCylinder(p2, 0.34, 0.03, 1.55, 0.31, 4.55, matWalnut);               // mesa baixa (nogueira)
  [1.0, 3.1, 5.2].forEach(a => addBox(p2, 0.02, 0.18, 0.02, 1.55 + Math.cos(a) * 0.28, 0.21, 4.55 + Math.sin(a) * 0.28, matGold));
  // ---------------------------------------------------------------------------
  // MODO NATAL: árvore com prendas, luzes no jardim e coroa na porta. Vive em grupos próprios
  // (bakeRoot) para o app os mostrar/esconder sem reconstruir; a aplicação decide quando (definição).
  // As lâmpadas são de 4 cores: as do grupo A e as do B acendem alternadamente (ver natal.twinkle).
  // ---------------------------------------------------------------------------
  const natalP1 = new THREE.Group();
  const natalP2 = new THREE.Group();
  [natalP1, natalP2].forEach(g => { g.userData.bakeRoot = true; g.visible = false; });
  p1.add(natalP1);
  p2.add(natalP2);
  const bulbDefs = [[0xff4a3d, 'A'], [0xffd27a, 'B'], [0x4da3ff, 'A'], [0x6bff8a, 'B']];
  const bulbMats = bulbDefs.map(([hex, set]) => ({ hex, set, mat: new THREE.MeshBasicMaterial({ color: hex, toneMapped: false }) }));
  const bulbGeo = r => new THREE.SphereGeometry(r, 6, 4);
  let bulbN = 0;
  function addBulb(group, r, x, y, z) {
    const m = new THREE.Mesh(bulbGeo(r), bulbMats[bulbN++ % bulbMats.length].mat);
    m.position.set(x, y, z);
    group.add(m);
  }
  // fio de luzes pendurado entre dois pontos (catenária simples: parábola)
  function lightString(group, [x0, y0, z0], [x1, y1, z1], sag, spacing = 0.3, r = 0.05) {
    const n = Math.max(2, Math.round(Math.hypot(x1 - x0, z1 - z0) / spacing));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      addBulb(group, r, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t - sag * 4 * t * (1 - t), z0 + (z1 - z0) * t);
    }
  }
  {
    // árvore nevada ao canto junto à varanda
    const matTree = new THREE.MeshStandardMaterial({ color: 0x9fb39a, roughness: 0.95 });   // verde polvilhado de branco
    // maior e afastada dos estores (de trás da janela só se via o topo); livre do móvel da TV e das mesas
    const k = 1.35;
    const tx = 1.90;
    const tz = 5.75;
    [[0.52, 0.70, 0.55], [0.40, 0.60, 0.95], [0.27, 0.50, 1.30]].forEach(([r, h, y]) => {
      const c = new THREE.Mesh(new THREE.ConeGeometry(r * k, h * k, 14), matTree);
      c.position.set(tx, 0.13 + y * k, tz);
      c.castShadow = c.receiveShadow = true;
      natalP2.add(c);
    });
    addCylinder(natalP2, 0.04 * k, 0.25 * k, tx, 0.25, tz, matWalnut);
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.07 * k), new THREE.MeshBasicMaterial({ color: 0xffe08a, toneMapped: false }));
    star.position.set(tx, 0.13 + 1.59 * k, tz);
    natalP2.add(star);
    for (let i = 0; i < 44; i++) {                       // espiral de luzes à volta da árvore
      const t = i / 44;
      const r = (0.50 * (1 - t) + 0.07) * k;
      const a = i * 2.4;
      addBulb(natalP2, 0.026, tx + Math.cos(a) * r, 0.13 + (0.45 + t * 1.15) * k, tz + Math.sin(a) * r);
    }
    // prendas ao pé da árvore
    const matGiftRed = new THREE.MeshStandardMaterial({ color: 0xb3342c, roughness: 0.6 });
    const matGiftWhite = new THREE.MeshStandardMaterial({ color: 0xf1ece2, roughness: 0.6 });
    const matGiftGreen = new THREE.MeshStandardMaterial({ color: 0x3d6b4a, roughness: 0.6 });
    [[0.26, 0.20, 0.26, -0.42, 0.18, matGiftRed], [0.22, 0.28, 0.22, -0.30, -0.28, matGiftWhite],
     [0.20, 0.16, 0.30, 0.10, 0.46, matGiftGreen], [0.18, 0.18, 0.18, -0.58, -0.22, matGiftRed]].forEach(([w, h, d, dx, dz, mat]) => {
      addBox(natalP2, w, h, d, tx + dx * k, 0.13 + h / 2, tz + dz * k, mat);
      addBox(natalP2, w + 0.01, h + 0.01, 0.03, tx + dx * k, 0.13 + h / 2, tz + dz * k, matGold);   // fita
    });
  }
  {
    // jardim: fios de luzes nos muros laterais, dois a atravessar e um no muro da frente
    const top = 1.66;
    const xi = W / 2 - 0.05;
    [-xi, xi].forEach(x => [[6.9, 8.7], [8.7, 10.5], [10.5, 12.3]].forEach(([za, zb]) => lightString(natalP1, [x, top, za], [x, top, zb], 0.16)));
    [8.2, 10.4].forEach(z => lightString(natalP1, [-xi, top, z], [xi, top, z], 0.55));
    lightString(natalP1, [-1.85, 1.06, 12.51], [0.6, 1.06, 12.51], 0.1);
    lightString(natalP1, [0.6, 1.06, 12.51], [3.0, 1.06, 12.51], 0.1);
    // coroa de Natal na porta de entrada
    const wy = VH * 0.72;
    const wreath = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.05, 8, 24), new THREE.MeshStandardMaterial({ color: 0x2f5a3a, roughness: 0.95 }));
    wreath.position.set(-2.50, wy, ZF + 0.08);
    natalP1.add(wreath);
    const matBow = new THREE.MeshStandardMaterial({ color: 0xb3342c, roughness: 0.6 });
    [-0.6, 0.6].forEach(rz => {
      const bow = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.06, 0.03), matBow);
      bow.position.set(-2.50, wy - 0.17, ZF + 0.12);
      bow.rotation.z = rz;
      natalP1.add(bow);
    });
  }
  // pisca-pisca: dois conjuntos que se alternam (o app chama isto de tempos a tempos)
  const natal = {
    groups: [natalP1, natalP2],
    twinkle(phase) {
      bulbMats.forEach(({ hex, set, mat }) => mat.color.setHex(hex).multiplyScalar((set === 'A') === (phase === 0) ? 1 : 0.3));
    }
  };
  // Cortinados leves junto ao envidraçado
  const matSheer = new THREE.MeshStandardMaterial({ color: 0xefe7db, roughness: 1, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  addWaveCurtains(p2, 'cortina_sala', [[3.05, -1, 0.50, 1.62], [-0.15, 1, 0.50, 1.62]], ZF - 0.22, matSheer);
  // Roborock Qrevo ProX (na base, junto ao móvel da TV) + Smart Home Hub
  anchor('roborock', addCylinder(p2, 0.18, 0.10, 2.55, 0.18, 2.55, new THREE.MeshStandardMaterial({ color: 0x2b2c2f, roughness: 0.35, metalness: 0.2 })));
  anchor('smart_hub', addBox(p2, 0.14, 0.05, 0.14, W / 2 - 0.25, 0.445, 3.30, matWhiteMatte));

  // Jantar: mesa oval em nogueira 240×120 com pé escultural + 8 cadeiras envolventes creme/nogueira
  addBox(p2, 3.40, 0.02, 2.30, 0.90, 0.13, 0.00, matRug);
  addCylinder(p2, 0.60, 0.05, 0.90, 0.75, 0.00, matWoodPanel, 2.0, 1.0);  // tampo oval 2,40 × 1,20
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.16, 0.58, 32), matWalnut);
  ped.position.set(0.90, 0.43, 0.00);
  ped.scale.set(1.7, 1, 0.75);
  ped.castShadow = ped.receiveShadow = true;
  p2.add(ped);
  addCylinder(p2, 0.40, 0.03, 0.90, 0.135, 0.00, matWalnut, 1.6, 0.8);    // base
  const matCreamDS = new THREE.MeshStandardMaterial({ color: 0xe9e2d6, roughness: 0.9, side: THREE.DoubleSide });
  const backGeo = new THREE.CylinderGeometry(0.25, 0.25, 0.32, 20, 1, true, Math.PI / 2, Math.PI);
  function addBarrelChair(x, z, facing) {
    const c = new THREE.Group();
    c.position.set(x, 0, z);
    c.rotation.y = facing;
    addBox(c, 0.46, 0.09, 0.44, 0, 0.47, 0.02, matCream);
    const back = new THREE.Mesh(backGeo, matCreamDS);
    back.position.set(0, 0.68, 0.02);
    back.castShadow = back.receiveShadow = true;
    c.add(back);
    [[-0.19, 0.18], [0.19, 0.18], [-0.19, -0.16], [0.19, -0.16]].forEach(([lx, lz]) => addBox(c, 0.035, 0.44, 0.035, lx, 0.22, lz, matWalnut));
    p2.add(c);
  }
  [0.25, 0.90, 1.55].forEach(cx => {
    addBarrelChair(cx, 0.80, Math.PI);
    addBarrelChair(cx, -0.80, 0);
  });
  addBarrelChair(-0.55, 0.00, Math.PI / 2);
  addBarrelChair(2.35, 0.00, -Math.PI / 2);
  // Candeeiro linear suspenso
  addBox(p2, 1.70, 0.035, 0.06, 0.90, 1.62, 0.00, matBronze);
  addBox(p2, 1.62, 0.01, 0.04, 0.90, 1.60, 0.00, matWarmLed);
  [0.25, 1.55].forEach(cx => addBox(p2, 0.008, 0.45, 0.008, cx, 1.86, 0.00, matBronze));

  // Cozinha: bancada corrida junto ao bloco de serviços (forno+micro, placa, lava-loiça, MLL, frigorífico)
  const kx = -0.42;
  addBox(p2, 0.65, 0.90, 4.20, kx, 0.50, -4.05, matWhiteMatte);
  addBox(p2, 0.67, 0.04, 4.20, kx, 0.96, -4.05, matQuartz);
  addBox(p2, 0.65, 2.10, 0.65, kx, 1.10, -2.10, matWhiteMatte);            // coluna forno + micro
  addBox(p2, 0.06, 0.45, 0.55, kx + 0.33, 1.35, -2.10, matBlackGlass);
  addBox(p2, 0.06, 0.40, 0.55, kx + 0.33, 0.80, -2.10, matBlackGlass);
  addBox(p2, 0.55, 0.02, 0.55, kx, 0.99, -2.80, matBlackGlass);             // placa
  addBox(p2, 0.45, 0.03, 0.50, kx, 0.98, -5.10, matSilverMetal);            // lava-loiça
  addBox(p2, 0.03, 0.34, 0.03, kx - 0.22, 1.15, -5.10, matBlackMetal);
  addBox(p2, 0.65, 2.10, 0.70, kx, 1.10, -6.30, matWhiteMatte);            // frigorífico encastrado
  addBox(p2, 0.03, 0.60, 4.20, -0.73, 1.30, -4.05, matQuartz);             // frente em quartzo branco
  addBox(p2, 0.04, 0.02, 3.00, -0.70, 1.60, -4.20, matWarmLed);
  // Ilha em quartzo branco (0,77 × 2,30) com bancos
  addBox(p2, 0.80, 0.92, 2.30, 1.47, 0.52, -4.60, matQuartz);
  [-5.30, -4.60, -3.90].forEach(sz => addBarStool(p2, 2.20, sz));
  addLight(p2, 'candeeiro_ilha', 1.47, 1.65, -4.60, 0xffd584, 0.14, 0.07, 2.00, 4.4);
  extras.candeeiro_ilha = [-5.35, -4.60, -3.85].map(pz => {
    const globe = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 16), matClearGlass);
    globe.position.set(1.47, 1.50, pz);
    p2.add(globe);
    return globe;
  });

  addLight(p2, 'sanca_sala', 1.45, 2.02, 6.45, 0xffcc66, 3.10, 0.06, 0.10, 5.0);
  addLight(p2, 'luz_lavandaria', -1.95, 1.75, -5.40, 0xe0f2fe, 0.20, 0.08, 0.20, 2.8);
  addOpeningBlind(p2, 'estore_sala', -0.15, 3.05, ZF + 0.12);
  addOpeningBlind(p2, 'estore_sala', -3.05, -1.95, ZF + 0.12);       // 2.º vão da sala
  addOpeningBlind(p2, 'estore_cozinha', -0.15, 3.05, ZB - 0.12);
  addOpeningBlind(p2, 'estore_lavandaria', -3.05, -1.95, ZB - 0.12);
  addAC(p2, 'ac_sala', 2.92, 1.80, 1.40, -Math.PI / 2);

  // ===========================================================================
  // PISO 3: Suíte 24,6 m² + Quarto de vestir 7,4 m² + IS suíte 5 m² · Corredor · IS 3 m² · 2 Quartos 13 m²
  //  Sem escada a subir: só o vão da escada que vem do piso 2.
  // ===========================================================================
  const p3 = floorGroups[3];
  const ext3 = buildExterior(p3, {
    finLength: L + 2.3,
    front: [op(0.98, 2.08), op(-1.95, -0.85)],    // 0,97 | 1,10 | 1,83 | 1,10 | 1,10
    back: [op(0.90, 2.00), op(-1.95, -0.85)]      // 1,05 | 1,10 | 1,75 | 1,10 | 1,10
  });
  addGlazing(p3, 0.98, 2.08, ZF, 1);
  addGlazing(p3, -1.95, -0.85, ZF, 1);
  addGlazing(p3, 0.90, 2.00, ZB, 1);
  addGlazing(p3, -1.95, -0.85, ZB, 1);
  addFloorSlab(p3, true);
  addBox(p3, W, 0.14, 1.00, 0, 0.07, 7.15, matBalconyStone);
  addBox(p3, W, 0.14, 1.00, 0, 0.07, -7.15, matBalconyStone);
  addSlabEdge(p3, 7.78);
  addSlabEdge(p3, -7.78);
  addBalconyRailing(p3, W, 0, 7.60);
  addBalconyRailing(p3, W, 0, -7.60);

  // Vão da escada fechado pela suíte e pelo quarto de vestir; abre para o corredor
  partition(p3, 'z', STAIR.zBottom + 0.06, -W / 2, 0.05);                        // suíte | vão + closet
  partition(p3, 'x', STAIR.x1, STAIR.zTop, STAIR.zBottom);                       // vão | closet
  partition(p3, 'x', 0.05, -0.65, STAIR.zBottom, [[0.55, 1.45]]);                // closet | passagem suíte
  partition(p3, 'z', -0.65, STAIR.x1, 0.05);                                     // closet | corredor
  // Passagem da suíte → corredor (porta) e casas de banho do lado nascente
  partition(p3, 'z', -0.65, 0.05, 1.25, [[0.15, 0.95]]);
  partition(p3, 'x', 1.25, -1.95, 3.35, [[0.55, 1.45], [-1.75, -1.05]]);         // IS suíte / IS | passagem/corredor
  partition(p3, 'z', 2.75, 1.25, W / 2);                                         // roupeiro | IS suíte
  partition(p3, 'z', -0.20, 1.25, W / 2);                                        // IS suíte | IS
  // Quartos
  partition(p3, 'z', -1.95, -W / 2, W / 2, [[0.15, 0.95], [-0.91, -0.12]]);     // corredor | quartos
  partition(p3, 'x', 0.02, -L / 2, -1.95);                                       // quarto | quarto

  // Suíte (fotos reais): cabeceira larga estofada bege — canais horizontais nos lados e 2 painéis
  // verticais ao centro —, remate em nogueira, moldura branca; mesas de cabeceira suspensas
  // (tampo nogueira + caixa branca); cama com base branca lacada; tapete creme grande.
  const bedZ = 4.98;
  const hbW = 3.0;                                   // largura total da cabeceira (ao longo de z)
  const hbX = -W / 2 + 0.03;
  addBox(p3, 0.05, 1.30, hbW, hbX, 0.77, bedZ, matWhiteMatte);           // moldura/fundo branco
  addBox(p3, 0.08, 0.07, hbW + 0.04, hbX + 0.04, 1.43, bedZ, matWalnut); // remate superior em nogueira
  [-1, 1].forEach(side => {
    // painéis verticais centrais
    addBox(p3, 0.07, 0.86, 0.27, hbX + 0.06, 0.94, bedZ + side * 0.15, matCream);
    // canais horizontais laterais (3 por lado)
    for (let r = 0; r < 3; r++) {
      addBox(p3, 0.07, 0.27, 1.16, hbX + 0.06, 0.65 + r * 0.29, bedZ + side * 0.88, matCream);
    }
    // mesa de cabeceira suspensa: tampo nogueira + caixa branca por baixo
    const nz = bedZ + side * 1.17;
    addBox(p3, 0.46, 0.07, 0.56, hbX + 0.27, 0.56, nz, matWalnut);
    addBox(p3, 0.40, 0.34, 0.50, hbX + 0.24, 0.29, nz, matWhiteMatte);
    addBox(p3, 0.06, 0.18, 0.06, hbX + 0.30, 0.43, nz, matWhiteMatte);    // pé/ligação
  });
  addBox(p3, 2.10, 0.30, 1.70, -1.92, 0.29, bedZ, matWhiteMatte);        // base branca lacada
  addBox(p3, 2.02, 0.26, 1.62, -1.94, 0.57, bedZ, matPillow);            // colchão
  addBox(p3, 1.25, 0.05, 1.68, -1.50, 0.71, bedZ, matSofa);              // edredão
  addBox(p3, 0.36, 0.14, 0.62, -2.72, 0.75, bedZ - 0.40, matPillow);
  addBox(p3, 0.36, 0.14, 0.62, -2.72, 0.75, bedZ + 0.40, matPillow);
  addBox(p3, 3.80, 0.015, 3.00, -1.20, 0.128, bedZ, matRug);             // tapete creme grande

  // Parede TV (empena nascente, fotos reais): painel greige flutuante com LED frio por trás,
  // nicho para a TV, móvel suspenso branco com tampo grosso em nogueira
  addBox(p3, 0.05, 1.42, 2.40, W / 2 - 0.10, 1.58, bedZ, new THREE.MeshStandardMaterial({ color: 0xd9d3c9, roughness: 0.85 }));
  anchor('tv_suite', addBox(p3, 0.03, 0.72, 1.25, W / 2 - 0.14, 1.60, bedZ, matBlackGlass.clone()));   // TV 65"
  addBox(p3, 0.42, 0.30, 2.40, W / 2 - 0.21, 0.56, bedZ, matWhiteMatte);   // móvel suspenso
  addBox(p3, 0.44, 0.08, 2.44, W / 2 - 0.22, 0.75, bedZ, matWalnut);      // tampo nogueira
  addLight(p3, 'led_painel_tv', W / 2 - 0.135, 1.60, bedZ, 0x9fd8ff, 0.02, 0.82, 1.35, 2.4);   // halo atrás da TV
  // Roupeiro da suíte (1,80 × 0,55)
  addBox(p3, 1.80, 2.10, 0.55, 2.15, 1.10, 3.07, matWhiteMatte);
  for (let i = 0; i < 3; i++) addBox(p3, 0.02, 0.50, 0.02, 1.55 + i * 0.6, 1.10, 3.36, matGold);

  // Quarto de vestir (U de roupeiros brancos)
  addBox(p3, 0.55, 2.10, 3.90, -1.68, 1.10, 1.32, matWhiteMatte);
  addBox(p3, 1.45, 2.10, 0.55, -0.68, 1.10, 3.10, matWhiteMatte);
  addBox(p3, 1.45, 2.10, 0.55, -0.68, 1.10, -0.37, matWhiteMatte);
  for (let i = 0; i < 5; i++) addBox(p3, 0.02, 0.50, 0.02, -1.39, 1.10, -0.10 + i * 0.7, matGold);

  // IS suíte (1,80 × 2,81): duche largo junto ao roupeiro, lavatório, sanita
  addBox(p3, 1.80, 0.02, 2.95, 2.15, 0.13, 1.27, matCeramic);
  addBox(p3, 1.80, 0.06, 0.80, 2.15, 0.16, 2.30, matMarble);
  addShowerGlass(p3, 1.10, 1.80, 1.90, true);
  addVanity(p3, 2.82, 1.10, 0.90, -Math.PI / 2);
  addBox(p3, 0.38, 0.42, 0.48, 1.55, 0.33, 0.06, matPillow);
  // IS (1,80 × 1,70)
  addBox(p3, 1.80, 0.02, 1.75, 2.15, 0.13, -1.08, matCeramic);
  addVanity(p3, 2.82, -0.60, 0.70, -Math.PI / 2);
  addBox(p3, 0.38, 0.42, 0.48, 1.55, 0.33, -0.46, matPillow);

  // Quartos (3,00 × ~4,70): roupeiro junto ao corredor, cama com cabeceira na empena
  [[1.92, W / 2 - 0.08, -1, 2.15], [-1.92, -W / 2 + 0.08, 1, -2.15]].forEach(([bx, hx, dir, wx]) => {
    const qz = -4.75;
    addBox(p3, 1.80, 2.10, 0.55, wx, 1.10, -2.30, matWhiteMatte);           // roupeiro
    addBox(p3, 0.10, 0.90, 1.64, hx, 0.55, qz, matCream);                  // cabeceira
    addBox(p3, 2.05, 0.36, 1.60, bx, 0.28, qz, matPillow);
    addBox(p3, 1.30, 0.08, 1.62, bx + dir * 0.35, 0.50, qz, matSofa);
    addBox(p3, 0.35, 0.12, 0.55, hx + dir * 0.30, 0.52, qz - 0.38, matPillow);
    addBox(p3, 0.35, 0.12, 0.55, hx + dir * 0.30, 0.52, qz + 0.38, matPillow);
    addBox(p3, 0.45, 0.45, 0.40, hx + dir * 0.25, 0.23, qz - 1.10, matWhiteMatte);
    addBox(p3, 0.45, 0.45, 0.40, hx + dir * 0.25, 0.23, qz + 1.10, matWhiteMatte);
    addBox(p3, 2.40, 0.01, 2.20, bx + dir * 0.10, 0.125, qz, matRug);
  });

  addLight(p3, 'luz_suite', -0.9, 1.95, bedZ, 0xffe4b5, 0.3, 0.08, 0.3, 3.8);
  addOpeningBlind(p3, 'estore_suite', 0.98, 2.08, ZF + 0.12);
  // Cortinados da suíte (Suite Curtain)
  const matSheer3 = new THREE.MeshStandardMaterial({ color: 0xefe7db, roughness: 1, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  addWaveCurtains(p3, 'cortina_suite', [[2.625, -1, 0.45, 1.66], [-2.525, 1, 0.45, 1.69]], ZF - 0.22, matSheer3);
  addOpeningBlind(p3, 'estore_suite', -1.95, -0.85, ZF + 0.12);      // 2.º vão da suíte
  addOpeningBlind(p3, 'estore_q1', 0.90, 2.00, ZB - 0.12);
  addOpeningBlind(p3, 'estore_q2', -1.95, -0.85, ZB - 0.12);
  addAC(p3, 'ac_suite', -2.92, 1.95, bedZ, Math.PI / 2);
  // Quartos: AC por cima da cabeceira (Quarto Esq. do lado do estore_q1, x > 0), TV LG 50" no
  // quarto direito, na parede em frente à cama, e base do aspirador Xiaomi no corredor
  addAC(p3, 'ac_q1', W / 2 - 0.13, 1.95, -4.75, -Math.PI / 2);
  addAC(p3, 'ac_q2', -W / 2 + 0.13, 1.95, -4.75, Math.PI / 2);
  anchor('tv_quarto', addBox(p3, 0.03, 0.64, 1.11, -0.05, 1.30, -4.75, matBlackGlass.clone()));
  anchor('xiaomi_aspirador', addCylinder(p3, 0.17, 0.10, 0.80, 0.18, -1.78, new THREE.MeshStandardMaterial({ color: 0xf2f2f0, roughness: 0.35 })));

  const exteriors = { 1: ext1, 2: ext2, 3: ext3 };

  // ===========================================================================
  // COBERTURA: laje (visível na vista "Todos") + array solar 6.55 kWp (botão)
  // ===========================================================================
  const roofSlab = new THREE.Group();
  roofSlab.visible = false;
  scene.add(roofSlab);
  const roofY = 3 * FH;
  addBox(roofSlab, 6.54, 0.30, 15.84, 0, roofY + 0.15, 0, matFacadeWhite);
  // Âncora do Solar Fotovoltaico (sobre os painéis)
  const solarAnchor = new THREE.Object3D();
  solarAnchor.position.set(0, roofY + 0.6, -0.15);
  roofSlab.add(solarAnchor);
  sceneObjects.solar_fv = { mesh: solarAnchor };
  addBox(roofSlab, 6.54, 0.32, 0.18, 0, roofY + 0.46, 7.83, matFacadeWhite);
  addBox(roofSlab, 6.54, 0.32, 0.18, 0, roofY + 0.46, -7.83, matFacadeWhite);
  addBox(roofSlab, 0.18, 0.32, 15.84, -3.18, roofY + 0.46, 0, matFacadeWhite);
  addBox(roofSlab, 0.18, 0.32, 15.84, 3.18, roofY + 0.46, 0, matFacadeWhite);
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 7; col++) {
      const panel = addBox(roofGroup, 1.72, 0.06, 1.05, -1.25 + row * 2.50, roofY + 0.55, -4.2 + col * 1.35, matSolarPanel);
      panel.rotation.x = 0.22;
    }
  }

  /**
   * Substitui a geometria procedural de um piso por um modelo .GLB exportado do Blender/SketchUp.
   * Mantém os nós interativos (luzes, estores, ACs) se tiverem userData.key ou nomes correspondentes.
   */
  const gltfLoader = new GLTFLoader();
  function loadCustomFloorModel(floorNum, glbPath) {
    gltfLoader.load(
      glbPath,
      (gltf) => {
        const targetGroup = floorGroups[floorNum];
        // Preserva luzes/estores interativos caso o GLB não os inclua
        const keep = targetGroup.children.filter(c => c.userData && (c.userData.key || c.userData.device));
        targetGroup.clear();
        gltf.scene.traverse((node) => {
          if (node.isMesh) {
            node.castShadow = true;
            node.receiveShadow = true;
            if (sceneObjects[node.name]) {
              node.userData.key = node.name;
              interactiveMeshes.push(node);
            }
          }
        });
        targetGroup.add(gltf.scene, ...keep);
        console.log(`[GLB] Modelo ${glbPath} carregado no Piso ${floorNum}`);
      },
      undefined,
      (err) => console.warn(`[GLB] Falha ao carregar ${glbPath}:`, err)
    );
  }

  // ===========================================================================
  // OTIMIZAÇÃO: funde toda a geometria estática por material (milhares de caixas → dezenas
  // de draw calls). Ficam de fora os objetos interativos (luzes, estores, ACs).
  // ===========================================================================
  function applyWorldUV(geo, size) {
    const pos = geo.attributes.position;
    const nrm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const ax = Math.abs(nrm.getX(i));
      const ay = Math.abs(nrm.getY(i));
      const az = Math.abs(nrm.getZ(i));
      let u;
      let v;
      if (ay >= ax && ay >= az) { u = pos.getX(i); v = pos.getZ(i); }
      else if (ax >= az) { u = pos.getZ(i); v = pos.getY(i); }
      else { u = pos.getX(i); v = pos.getY(i); }
      uv.setXY(i, u / size, v / size);
    }
    uv.needsUpdate = true;
  }

  function bakeGroup(group) {
    group.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
    const buckets = new Map();
    const toRemove = [];
    const subRoots = [];

    (function walk(node) {
      node.children.forEach(child => {
        if (child.userData.bakeRoot) { subRoots.push(child); return; }
        if (child.userData.key || child.isLight) return;
        if (child.isMesh) {
          const geo = child.geometry.clone();
          geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, child.matrixWorld));
          if (worldUV.has(child.material)) applyWorldUV(geo, worldUV.get(child.material));
          const k = `${child.material.uuid}|${child.castShadow}|${child.receiveShadow}`;
          if (!buckets.has(k)) buckets.set(k, { mat: child.material, cast: child.castShadow, recv: child.receiveShadow, geos: [] });
          buckets.get(k).geos.push(geo);
          toRemove.push(child);
          return;
        }
        walk(child);
      });
    })(group);

    toRemove.forEach(m => { m.parent.remove(m); m.geometry.dispose(); });
    // Remove grupos que ficaram vazios (cadeiras, móveis de WC…)
    (function prune(node) {
      [...node.children].forEach(c => {
        if (c.isGroup && !c.userData.bakeRoot) {
          prune(c);
          if (c.children.length === 0) node.remove(c);
        }
      });
    })(group);

    buckets.forEach(({ mat, cast, recv, geos }) => {
      const merged = mergeGeometries(geos, false);
      geos.forEach(g => g.dispose());
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = cast;
      mesh.receiveShadow = recv;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    });
    subRoots.forEach(bakeGroup);
  }
  // ---------------------------------------------------------------------------
  // Peças dos aparelhos: cada uma vai para um grupo próprio, que o editor de posições move e roda.
  // root.position = sítio do aparelho; o grupo interior desfaz esse desvio, por isso as peças
  // mantêm as coordenadas do piso (estores, auréolas e cortinas continuam a funcionar).
  // ---------------------------------------------------------------------------
  function wrapDevice(key, floor, objects, at) {
    const root = new THREE.Group();
    root.userData = { bakeRoot: true, device: key };
    root.position.copy(at);
    const inner = new THREE.Group();
    inner.position.copy(at).negate();
    inner.add(...objects);
    root.add(inner);
    floorGroups[floor].add(root);
    return root;
  }
  scene.updateMatrixWorld(true);
  Object.entries(sceneObjects).forEach(([key, o]) => {
    let top = o.mesh;
    while (top.parent && top.parent !== scene && ![1, 2, 3].some(p => floorGroups[p] === top.parent)) top = top.parent;
    const floor = [1, 2, 3].find(p => floorGroups[p] === top.parent);
    if (!floor) return;                                        // cobertura (solar): fixa
    const at = floorGroups[floor].worldToLocal(o.mesh.getWorldPosition(new THREE.Vector3()));
    const objects = whole[key] ? [whole[key]]
      : [...(o.panels || o.parts?.map(x => x.mesh) || [o.mesh]), ...(o.light ? [o.light] : []), ...(extras[key] || [])];
    o.root = wrapDevice(key, floor, objects, at);
    o.home = { floor: String(floor), x: at.x, y: at.y, z: at.z };
  });

  // Peça por tipo, para os aparelhos que não vêm desenhados (tomadas, importados do HA)
  const matPiece = new THREE.MeshStandardMaterial({ color: 0xf2f2f0, roughness: 0.4 });
  const matPieceDark = new THREE.MeshStandardMaterial({ color: 0x17181b, roughness: 0.3, metalness: 0.3 });
  const PIECES = {                                             // [altura a que fica, corpo, detalhe]
    light:   [2.00, ['sphere', 0.14], null],
    blind:   [1.20, ['box', 1.20, 1.40, 0.06], null],
    curtain: [1.20, ['box', 0.90, 2.20, 0.10], null],
    ac:      [1.90, ['box', 0.95, 0.28, 0.22], ['box', 0.85, 0.03, 0.02, 0, -0.08, 0.12]],
    tv:      [1.30, ['box', 1.10, 0.64, 0.04], null],
    vacuum:  [0.18, ['cyl', 0.17, 0.10], ['cyl', 0.05, 0.03, 0, 0.06, 0]],
    laundry: [0.47, ['box', 0.60, 0.85, 0.60], ['cyl', 0.19, 0.03, 0, 0, 0.31, Math.PI / 2]],
    heater:  [0.90, ['cyl', 0.26, 1.60], null],
    charger: [1.10, ['box', 0.30, 0.46, 0.11], ['box', 0.02, 0.30, 0.01, 0.09, 0, 0.06]],
    camera:  [1.70, ['box', 0.12, 0.12, 0.16], ['cyl', 0.035, 0.02, 0, 0, 0.09, Math.PI / 2]],
    lock:    [1.00, ['box', 0.08, 0.24, 0.05], ['cyl', 0.025, 0.03, 0, 0.04, 0.035, Math.PI / 2]],
    hub:     [0.50, ['box', 0.14, 0.05, 0.14], null],
    switch:  [0.35, ['box', 0.10, 0.10, 0.05], ['box', 0.05, 0.05, 0.01, 0, 0, 0.03]],
    solar:   [0.62, ['box', 0.20, 1.00, 0.60], null],
    other:   [0.60, ['box', 0.25, 0.25, 0.25], null]
  };
  const pieceHeight = type => (PIECES[type] || PIECES.other)[0];
  function shape(group, [kind, a, b, c, ...rest], mat) {
    if (kind === 'box') { const [x = 0, y = 0, z = 0] = rest; return addBox(group, a, b, c, x, y, z, mat); }
    if (kind === 'sphere') { const m = new THREE.Mesh(new THREE.SphereGeometry(a, 16, 12), mat); group.add(m); return m; }
    // cilindro: ['cyl', raio, altura, x, y, z, inclinação]
    const [y = 0, z = 0, tilt = 0] = rest;
    const m = addCylinder(group, a, b, c || 0, y, z, mat);
    m.rotation.x = tilt;
    return m;
  }
  // devolve { mesh, root, made } já pousado no piso 1; quem chama põe-no no sítio
  function makePiece(key, type) {
    const [, bodyDef, detailDef] = PIECES[type] || PIECES.other;
    const dark = type === 'tv' || type === 'camera';
    const group = new THREE.Group();
    const mat = (type === 'camera' ? matPiece : dark ? matPieceDark : matPiece).clone();   // próprio: acende com o estado
    if (type === 'light') { mat.color.setHex(0xffdca8); mat.emissive.setHex(0xffdca8); mat.emissiveIntensity = 0.5; }
    const body = shape(group, bodyDef, mat);
    body.userData.key = key;
    interactiveMeshes.push(body);
    if (detailDef) shape(group, detailDef, matPieceDark);
    const root = wrapDevice(key, 1, [group], new THREE.Vector3());
    return { mesh: body, root, made: true };
  }

  [floorGroups[1], floorGroups[2], floorGroups[3], roofSlab, roofGroup].forEach(bakeGroup);

  return {
    floorGroups,
    roofGroup,
    roofSlab,
    exteriors,
    interactiveMeshes,
    sceneObjects,
    natal,
    makePiece,
    pieceHeight,
    loadCustomFloorModel
  };
}
