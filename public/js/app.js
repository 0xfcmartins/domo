import './auth.js';
// Escapa texto vindo do servidor, da SmartThings ou do HA antes de o pôr em innerHTML
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildHouseScene } from './house-builder.js';
import { buildSurroundings } from './surroundings.js';
import { simulateDay, nowSnapshot, history, STEPS, TARIFF_BUY } from './energy.js';

// Estado inicial vazio: tudo vem do servidor (/api/state + SSE). Sem servidor, o tablet mostra
// "a ligar ao servidor…" em vez de dados de exemplo.
let state = {
  climate: { targetTemp: 22.5, indoorTemp: null, humidity: null },
  energy: { todayKwh: null, solarKw: null },
  devices: {}
};

let activeFloor = '1';
let showRoof = false;
let backendOnline = false;
// faixa "sem ligação": só depois de uns segundos, para os soluços do SSE não a fazerem piscar
var offlineTimer = null;
// aviso quando a sessão da SmartThings cai: os aparelhos dela deixam de responder
function stNotice() {
  const st = state.st;
  let el = document.getElementById('st-banner');
  if (!backendOnline || !st?.expired) { el?.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'st-banner'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = st.renew === 'a renovar' ? 'SmartThings: a renovar a sessão…'
    : st.renew === 'espera' ? 'SmartThings desligada: volta a tentar mais tarde'
    : 'SmartThings precisa que inicies sessão no PC';
}

function setOnline(on) {
  backendOnline = on;
  if (on) {
    clearTimeout(offlineTimer); offlineTimer = null;
    document.getElementById('offline-banner')?.remove();
    return;
  }
  if (offlineTimer || DEMO || document.getElementById('offline-banner')) return;
  const since = new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    const el = document.createElement('div');
    el.id = 'offline-banner';
    el.setAttribute('role', 'alert');
    el.textContent = `Sem ligação ao servidor desde as ${since}`;
    document.body.appendChild(el);
  }, 4000);
}

// Setup Three.js
const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();

// ---------------------------------------------------------------------------
// Perfil de qualidade: tablets/ecrãs táteis usam definições mais leves (?quality=high|low força)
// ---------------------------------------------------------------------------
const qs = new URLSearchParams(window.location.search);
// ?demo=1 liga/desliga tudo para testar animações; ?sim=1 mostra a energia simulada (sem inversor)
var DEMO = qs.get('demo') === '1';
var ENERGY_SIM = DEMO || qs.get('sim') === '1';
// Tablet de parede (/): só controlo rápido. Operador no PC local (/operador): energia, animais, definições.
const OPERATOR = document.documentElement.classList.contains('op');
const EDIT_PINS = new URLSearchParams(location.search).has('posicionar');   // editor de posições (/admin)
const PHONE = document.documentElement.classList.contains('phone');          // telemóvel: layout vertical, 3D leve
const MINI = document.documentElement.classList.contains('phone-mini');      // Flip dobrado (ecrã de capa): sem 3D
const isTouch = window.matchMedia('(pointer: coarse)').matches;
// a qualidade do tablet é escolhida no operador (tabletQuality); a do PC fica só no PC (quality)
const storedQuality = (() => { try { return JSON.parse(localStorage.getItem('domo.settings') || '{}')[OPERATOR ? 'quality' : 'tabletQuality']; } catch { return null; } })();
const wantQ = qs.get('quality') || (storedQuality && storedQuality !== 'auto' ? storedQuality : null);
const LOW = wantQ === 'low' || (wantQ !== 'high' && (isTouch || (navigator.hardwareConcurrency || 8) <= 4));
document.body.classList.toggle('low-power', LOW);

const camera = new THREE.PerspectiveCamera(36, window.innerWidth / window.innerHeight, 0.1, 150);
camera.position.set(-13.8, 13.8, 15.8);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
// Resolução adaptativa: nítida em repouso, mais leve enquanto a câmara/estores se mexem
const DPR_FULL = Math.min(window.devicePixelRatio, LOW ? 1.5 : 2);
const DPR_MOVE = Math.min(DPR_FULL, LOW ? 1.0 : 1.5);
let currentDPR = DPR_FULL;
renderer.setPixelRatio(DPR_FULL);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = LOW ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;           // sombras estáticas: só recalculadas quando algo muda
renderer.toneMapping = THREE.NeutralToneMapping;  // cores fiéis (branco/oliva/madeira) sem o tom laranja do ACES
renderer.toneMappingExposure = 1.05;
container.appendChild(renderer.domElement);

const pmremGenerator = new THREE.PMREMGenerator(renderer);
scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.55;
pmremGenerator.dispose();

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.09;
controls.target.set(0, 1.1, 0.4);
controls.maxPolarAngle = Math.PI / 2.08;
controls.minDistance = 4;
controls.maxDistance = 70;
controls.screenSpacePanning = true;
controls.rotateSpeed = isTouch ? 0.7 : 1.0;
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

// Luz: céu/solo + sol (sul/nascente) com sombra a cobrir a moradia inteira e o jardim
const hemiLight = new THREE.HemisphereLight(0xf6f1ea, 0x6b5f55, 0.65);
scene.add(hemiLight);
const sunLight = new THREE.DirectionalLight(0xfff1dc, 2.1);
sunLight.position.set(13, 21, 13);   // sul/nascente: sombras caem para o lado visível da câmara
sunLight.target.position.set(0, 3, 2.5);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);   // estáticas: o tamanho só pesa quando são recalculadas
Object.assign(sunLight.shadow.camera, { left: -13, right: 13, top: 15, bottom: -15, near: 4, far: 60 });
sunLight.shadow.camera.updateProjectionMatrix();
sunLight.shadow.bias = -0.0005;
sunLight.shadow.normalBias = 0.025;
sunLight.shadow.radius = 3;
scene.add(sunLight, sunLight.target);

// Terreno, rua e plantas à volta da casa (dá chão e recebe as sombras)
const surroundings = buildSurroundings(scene, { anisotropy: Math.min(LOW ? 4 : 8, renderer.capabilities.getMaxAnisotropy()) });

const {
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
} = (window.__tBuild0 = performance.now(), buildHouseScene(scene, { anisotropy: Math.min(LOW ? 4 : 8, renderer.capabilities.getMaxAnisotropy()) }));
window.__tBuild1 = performance.now();

// Expõe helper global para carregar modelos GLB do Blender/SketchUp quando adicionados a public/models/
window.loadCustomFloorModel = loadCustomFloorModel;

// ---------------------------------------------------------------------------
// Câmara: vistas por piso + voo suave até ao dispositivo acionado
// ---------------------------------------------------------------------------
// os pisos ficam à altura real (3,1 m por piso): a câmara sobe até ao piso escolhido
const VIEWS = {
  1:   { pos: [-13.8, 13.8, 15.8], target: [0, 1.1, 0.4] },
  2:   { pos: [-13.8, 16.9, 15.8], target: [0, 4.2, 0.4] },
  3:   { pos: [-13.8, 20.0, 15.8], target: [0, 7.3, 0.4] },
  all: { pos: [-22.0, 15.5, 20.5], target: [0, 4.4, 0.6] }
};
let fly = null;
const WAKE_FLY_MS = 450;   // regresso do modo ambiente: curto, para responder ao toque
let controlsActive = false;
controls.addEventListener('start', () => { fly = null; controlsActive = true; viewTakenOver = true; });   // arrastar a meio da abertura: fica o ângulo escolhido
controls.addEventListener('end', () => { controlsActive = false; });

// Render a pedido: o tablet só desenha quando algo muda (poupa bateria/CPU e evita aquecer)
let renderFrames = 2;
let shadowsDirty = true;
function requestRender(frames = 2) { if (MINI) return; renderFrames = Math.max(renderFrames, frames); }
function invalidateShadows() { shadowsDirty = true; requestRender(); }
controls.addEventListener('change', () => requestRender());
window.addEventListener('resize', () => requestRender());
// O Android pode retirar a memória gráfica a um tablet sempre ligado. As texturas geradas, o mapa de
// ambiente e as sombras perdem-se: recarregar é a forma segura de recuperar tudo
let contextLostTimer = null;
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  contextLostTimer ??= setTimeout(() => location.reload(), 10000);   // se não for devolvida
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  clearTimeout(contextLostTimer);
  location.reload();
});

// Enquadramento consciente da UI: o centro da vista foge ao painel (lateral em paisagem,
// folha inferior em retrato) e em retrato a câmara afasta-se para a maquete caber na largura.
function isPortrait() { return window.innerHeight > window.innerWidth; }

// Área livre para a maquete (entre barra de topo, colunas e cartão de cenas)
let freeRect = { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight };
function computeFreeRect() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const box = sel => {
    const el = document.querySelector(sel);
    if (!el || el.offsetParent === null) return null;          // escondido nas definições
    const r = el.getBoundingClientRect();
    return r.width > 0 ? r : null;
  };
  const top = box('.topbar');
  const left = box('.left-col');
  const right = box('.right-col');
  const bottom = box('.bottom-row');
  if (document.body.classList.contains('ambient')) return { l: 0, t: h * 0.04, r: w, b: h * 0.78 };
  if (PHONE) {                                              // telemóvel: o 3D fica entre a barra de cima e o painel arrastável
    const ps = document.getElementById('phone-sheet');       // position: fixed → offsetParent é null, por isso não passa por box()
    return { l: 0, t: top ? top.bottom : 0, r: w, b: ps ? ps.getBoundingClientRect().top + 14 : h };
  }
  const r = { l: 0, t: top ? top.bottom : 0, r: w, b: bottom ? bottom.top + 30 : h };
  if (!isPortrait()) {
    if (left) r.l = left.right;
    if (right) r.r = right.left;
  }
  return r;
}
// Afasta a câmara quando a área livre é pequena (referência: 1275×1000 livres = escala 1)
function framingScale() {
  const h = window.innerHeight;
  const fw = Math.max(200, freeRect.r - freeRect.l);
  const fh = Math.max(200, freeRect.b - freeRect.t);
  return THREE.MathUtils.clamp(Math.max(1, 1.08 * h / fw, 0.88 * h / fh), 1, 2.3);
}
function updateFraming() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  freeRect = computeFreeRect();
  const cx = (freeRect.l + freeRect.r) / 2;
  const cy = (freeRect.t + freeRect.b) / 2;
  camera.aspect = w / h;
  camera.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);
  camera.updateProjectionMatrix();
}

// Telemóvel: o 3D ocupa o ecrã e as cenas, o acesso rápido e os aparelhos do piso vão para um painel
// arrastável por baixo (3 alturas: só cenas, meio, cheio). Os mesmos cartões e controlos do tablet.
function initPhoneSheet() {
  if (!PHONE) return;
  const sheet = document.createElement('div');
  sheet.id = 'phone-sheet';
  const handle = document.createElement('button');
  handle.className = 'ps-handle';
  handle.setAttribute('aria-label', 'Painel de controlo');
  handle.innerHTML = '<i></i>';
  const body = document.createElement('div');
  body.className = 'ps-body';
  ['.bottom-row', '.quick-card', '.right-col'].forEach(sel => { const n = document.querySelector(sel); if (n) body.append(n); });
  sheet.append(handle, body);
  document.body.append(sheet);
  const stops = () => {
    const mid = Math.round(window.innerHeight * 0.58);
    const scenes = body.querySelector('.bottom-row')?.offsetHeight || 0;   // recolhido mostra as cenas inteiras
    const low = scenes ? handle.offsetHeight + scenes + (parseFloat(getComputedStyle(sheet).paddingBottom) || 0) + 8 : 0;
    return [Math.min(mid - 40, Math.max(Math.round(window.innerHeight * 0.17), low)), mid, Math.round(window.innerHeight * 0.86)];
  };
  let h = stops()[1];
  let startY = 0, startH = 0, drag = false, moved = false;
  const apply = (v, anim) => { h = v; sheet.style.transition = anim ? 'height 0.25s ease' : 'none'; sheet.style.height = `${v}px`; };
  apply(h, false);
  const reframe = () => { updateFraming(); requestRender(); };
  handle.addEventListener('pointerdown', e => { drag = true; moved = false; startY = e.clientY; startH = h; handle.setPointerCapture(e.pointerId); });
  handle.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = startY - e.clientY;
    if (Math.abs(dy) > 4) moved = true;
    const s = stops();
    apply(Math.min(s[2], Math.max(s[0], startH + dy)), false);
    reframe();
  });
  const end = () => {
    if (!drag) return;
    drag = false;
    const s = stops();
    const t = moved ? s.reduce((a, b) => (Math.abs(b - h) < Math.abs(a - h) ? b : a)) : (h < s[1] - 10 ? s[1] : h < s[2] - 10 ? s[2] : s[0]);   // toque: sobe um nível (e volta a baixo)
    apply(t, true);
    setTimeout(reframe, 280);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  // arrastar pelo conteúdo: para cima abre o painel antes de fazer scroll; para baixo, já no topo, recolhe-o.
  // Nunca a partir de "Manter" (o gesto não seria cancelado e a porta abria) nem de um cursor
  let touch = null;
  body.addEventListener('touchstart', e => {
    touch = e.touches.length === 1 && !e.target.closest('.hold, input')
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, h, mode: null } : null;
  }, { passive: true });
  body.addEventListener('touchmove', e => {
    if (!touch) return;
    const dy = touch.y - e.touches[0].clientY;
    if (!touch.mode) {
      if (!dy) return;
      const s = stops();
      const sheetMove = Math.abs(dy) > Math.abs(e.touches[0].clientX - touch.x) && (dy > 0 ? h < s[2] - 2 : body.scrollTop <= 0 && h > s[0] + 2);
      touch.mode = sheetMove ? 'sheet' : 'scroll';
    }
    if (touch.mode !== 'sheet') return;
    e.preventDefault();
    if (Math.abs(dy) > 8) swallowClick = true;
    const s = stops();
    apply(Math.min(s[2], Math.max(s[0], touch.h + dy)), false);
    reframe();
  }, { passive: false });
  const release = () => {
    if (touch?.mode === 'sheet') {
      const s = stops();
      const up = h > touch.h;
      apply(Math.abs(h - touch.h) < 30 ? touch.h : (up ? s.find(v => v >= h - 1) ?? s[2] : [...s].reverse().find(v => v <= h + 1) ?? s[0]), true);
      setTimeout(reframe, 280);
    }
    touch = null;
  };
  body.addEventListener('touchend', release);
  body.addEventListener('touchcancel', release);
  window.addEventListener('resize', () => { const s = stops(); apply(s.reduce((a, b) => (Math.abs(b - h) < Math.abs(a - h) ? b : a)), false); reframe(); });
  setTimeout(reframe, 50);
}

// Curvas de animação (cubic-bezier como no CSS), resolvidas por bisseção: estáveis em qualquer curva
function bezier(x1, y1, x2, y2) {
  const coord = (t, a1, a2) => ((1 - 3 * a2 + 3 * a1) * t * t * t) + ((3 * a2 - 6 * a1) * t * t) + (3 * a1 * t);
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 20; i++) {
      const cx = coord(t, x1, x2);
      if (Math.abs(cx - x) < 1e-5) break;
      if (cx < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return coord(t, y1, y2);
  };
}
const EASE = {
  move: bezier(0.62, 0, 0.18, 1),     // deslocações: arranque firme, aterragem longa e suave
  land: bezier(0.22, 1, 0.36, 1),     // pisos que pousam: desaceleram até assentar
  lift: bezier(0.4, 0, 0.6, 1),       // pisos que levantam
  slide: bezier(0.3, 0.05, 0.2, 1),   // abertura: pisos que chegam de lado (o percurso lê-se, trava no fim)
  fade: bezier(0.4, 0, 0.2, 1)        // opacidade
};

// Relógio das animações: ?animt= / __tr.seek() congelam-no num instante (depuração)
let clockFreeze = null;
const animClock = () => clockFreeze ?? performance.now();

// Voo da câmara: interpolação em órbita (alvo, distância em escala log, ângulos pelo caminho
// mais curto), com duração e curva fixas — a mesma das transições de piso, para andarem juntas.
const _sph = new THREE.Spherical();
function flyTo(pos, target, instant = false, dur = null) {
  clockFreeze = null;                             // um movimento novo retoma o relógio de depuração
  const t = target.isVector3 ? target.clone() : new THREE.Vector3(...target);
  const off = (pos.isVector3 ? pos.clone() : new THREE.Vector3(...pos)).sub(t).multiplyScalar(framingScale());
  off.setLength(THREE.MathUtils.clamp(off.length(), controls.minDistance + 0.1, controls.maxDistance - 0.5));
  const p = off.clone().add(t);
  // trava a inércia que o utilizador tenha deixado na órbita (senão desvia o voo)
  controls._sphericalDelta?.set(0, 0, 0);
  controls._panOffset?.set(0, 0, 0);
  if (instant) {
    camera.position.copy(p);
    controls.target.copy(t);
    fly = null;
  } else {
    const from = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    const to = new THREE.Spherical().setFromVector3(off);
    let dTheta = to.theta - from.theta;
    dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta));
    const span = camera.position.distanceTo(p) + controls.target.distanceTo(t);
    fly = {
      fromT: controls.target.clone(), toT: t, from, to, dTheta,
      t0: performance.now(),
      dur: dur ?? THREE.MathUtils.clamp(620 + span * 24, 700, 1300)
    };
  }
  requestRender();
}
function stepFly() {
  const k = THREE.MathUtils.clamp((animClock() - fly.t0) / fly.dur, 0, 1);
  const e = EASE.move(k);
  controls.target.lerpVectors(fly.fromT, fly.toT, e);
  _sph.radius = Math.exp(THREE.MathUtils.lerp(Math.log(fly.from.radius), Math.log(fly.to.radius), e));
  _sph.phi = THREE.MathUtils.lerp(fly.from.phi, fly.to.phi, e);
  _sph.theta = fly.from.theta + fly.dTheta * e;
  camera.position.setFromSpherical(_sph).add(controls.target);
  if (k >= 1 && clockFreeze === null) fly = null;
}

let flashHelper = null;
function flash(mesh) {
  if (flashHelper) scene.remove(flashHelper);
  flashHelper = new THREE.BoxHelper(mesh, 0x38bdf8);
  scene.add(flashHelper);
  const h = flashHelper;
  setTimeout(() => { if (flashHelper === h) { scene.remove(h); flashHelper = null; requestRender(); } }, 1800);
  requestRender();
}

// Leva a maquete ao piso, se preciso, e devolve quanto falta da deslocação (ms), para a câmara
// chegar ao mesmo tempo (também quando já há uma transição para esse piso a decorrer)
function goToFloor(floor) {
  if (activeFloor !== floor) return selectFloor(floor, { fly: false });
  const left = floorAnim?.D ? floorAnim.t0 + floorAnim.D - performance.now() : 0;
  return left > 350 ? left : null;
}
// Leva o 3D ao piso do dispositivo e aproxima a câmara para mostrar o evento
function focusDevice(key) {
  const dev = state.devices[key];
  const obj = sceneObjects[key];
  if (!dev) return;
  if (!obj) {                                     // sem sítio no 3D (ex.: tomadas espalhadas): mostra o piso
    viewTakenOver = true;
    goToFloor(['1', '2', '3'].includes(dev.floor) ? dev.floor : 'all');
    return;
  }
  const devFloor = ['1', '2', '3'].includes(dev.floor) ? dev.floor : 'all';
  viewTakenOver = true;                           // a abertura já não muda a vista no fim
  const D = goToFloor(devFloor);
  scene.updateMatrixWorld(true);
  const p = new THREE.Vector3();
  (obj.pin || obj.mesh).getWorldPosition(p);
  // posição final: o piso (ou a cobertura) pode estar a animar, a abertura também o desvia e roda
  const fg = floorGroups[Number(dev.floor)];
  if (fg && devFloor !== 'all') { fg.worldToLocal(p); p.y += floorFinalY(Number(dev.floor)); }
  if (dev.floor === 'roof') roofSlab.worldToLocal(p);                                      // na vista Casa a cobertura assenta em 0
  if (dev.type === 'blind') p.y = Math.max(p.y, 0.9);
  // vistos de dentro da casa: a fachada traseira é mais alta (1,95 m) e tapava o que está encostado a ela
  const off = new THREE.Vector3(p.x < -2 ? 4.2 : -4.2, 5.2, 5.4);
  if (dev.type === 'blind') off.set(-3.2, 3.6, p.z < 0 ? -6.0 : 6.0);   // estores/portão: vistos de fora
  flyTo(p.clone().add(off), p, false, D || null);
  flash(obj.mesh);
}

function focusPoint(floor, target, offset) {
  const D = goToFloor(floor);
  const t = new THREE.Vector3(...target).add(new THREE.Vector3(0, FLOOR_Y_ALL[Number(floor)] ?? 0, 0));   // coordenadas do piso
  flyTo(t.clone().add(new THREE.Vector3(...offset)), t, false, D || null);
}

async function syncBackend() {
  if (window.location.protocol === 'file:') return;
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    state = remote;
    setOnline(true);
    onlyFromSmartThings(state);                   // antes das definições, que redesenham os cartões
    holdPending(state);
    applyRemoteSettings(state.settings);
    onlyFromSmartThings(state);                   // outra vez: o stOnly pode ter mudado
    reapplyEnergySim();
    updateAll();

    openEvents();
  } catch (err) {
    console.warn('[servidor] sem estado do servidor, nova tentativa em 5 s:', err?.message || err);
    setOnline(false);
    setTimeout(syncBackend, 5000);                // o tablet pode arrancar antes do servidor (falha de luz)
  }
}

// Estados em tempo real. O servidor envia um ping a cada 25 s: se passarem 60 s sem nada, a ligação
// morreu em silêncio (Wi-Fi adormecido) e abre-se outra, que traz logo o estado completo
const SSE_SILENCE_MS = 60000;
let events = null;
let lastEventAt = 0;
function openEvents() {
  events?.close();
  const ev = events = new EventSource('/api/events');
  lastEventAt = Date.now();
  // o EventSource volta a ligar sozinho; até lá o tablet mostra que está sem servidor e não envia comandos
  ev.onerror = () => { window.domoAuthCheck?.(); if (backendOnline) { setOnline(false); updateAll(); } };
  ev.onopen = () => { lastEventAt = Date.now(); if (!backendOnline) { setOnline(true); updateAll(); } };
  ev.addEventListener('ping', () => { lastEventAt = Date.now(); });
  ev.onmessage = (msg) => {
    lastEventAt = Date.now();
    setOnline(true);
    const prev = state;
    state = JSON.parse(msg.data);
    laundryNotices(prev, state);
    onlyFromSmartThings(state);                   // antes das definições, que redesenham os cartões
    holdPending(state);
    applyRemoteSettings(state.settings);
    onlyFromSmartThings(state);                   // outra vez: o stOnly pode ter mudado
    reapplyEnergySim();
    updateAll();
  };
}
setInterval(() => {
  if (!events || Date.now() - lastEventAt < SSE_SILENCE_MS) return;
  if (backendOnline) { setOnline(false); updateAll(); }
  openEvents();
}, 10000);

const READONLY = new Set(['camera', 'hub', 'solar', 'laundry']);

// O que chega do servidor: os planeados ficam só no /admin; teste "só SmartThings" deixa só esses
const APPLIANCE_TYPES = new Set(['ac', 'tv', 'vacuum', 'laundry', 'charger', 'heater', 'hub', 'solar']);
var hiddenAppliances = new Set();                 // aparelhos sem ligação: também saem do modelo 3D
function onlyFromSmartThings(st) {
  if (!st?.devices) return;
  const all = st.allDevices ?? st.devices;          // pode ser chamada duas vezes sobre o mesmo estado
  hiddenAppliances = new Set(Object.entries(all).filter(([, d]) => d.planned && APPLIANCE_TYPES.has(d.type)).map(([k]) => k));
  st.allDevices = all;                              // todos (inclui planeados e escondidos): o modo posicionar usa-os
  st.devices = Object.fromEntries(Object.entries(all).filter(([, d]) => !d.planned && d.onTablet !== false && (!settings?.stOnly || d.link === 'smartthings')));
}

// Máquina da roupa: fica na app SmartThings (onde está a IA); o dashboard mostra a fase (rotinas da app
// → gancho local, ou tomada com medição) e abre a app. No Android abre a app; fora dele, a versão web.
const ST_WEB = 'https://my.smartthings.com';
function openSmartThings() {
  if (/Android/i.test(navigator.userAgent)) {
    location.href = `intent://#Intent;package=com.samsung.android.oneconnect;S.browser_fallback_url=${encodeURIComponent(ST_WEB)};end`;
  } else window.open(ST_WEB, '_blank', 'noopener');
}
const LAUNDRY_TXT = { idle: 'Parada', washing: 'A lavar', drying: 'A secar', running: 'A trabalhar', paused: 'Em pausa', done: 'Roupa pronta' };
const hhmm = iso => { const t = new Date(iso); return Number.isNaN(+t) ? '' : t.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }); };
function laundryText(d) {
  const p = d.phase || (d.state ? 'running' : 'idle');
  const at = d.phaseSince ? hhmm(d.phaseSince) : '';
  if (p === 'done') return `${LAUNDRY_TXT.done}${at ? ` · ${at}` : ''}`;
  if (p === 'idle') {
    if (d.remote === false) return 'Parada · prepara na máquina para arrancar daqui';
    return d.prepMin ? `Pronta a arrancar · ${Math.floor(d.prepMin / 60)} h ${String(d.prepMin % 60).padStart(2, '0')} min` : 'Pronta a arrancar';
  }
  const left = d.endsAt ? Math.round((new Date(d.endsAt) - Date.now()) / 60000) : null;
  if (left != null && left > 0 && (p === 'washing' || p === 'drying' || p === 'running')) return `${LAUNDRY_TXT[p] || LAUNDRY_TXT.running} · falta${left === 1 ? '' : 'm'} ${left} min`;
  return `${LAUNDRY_TXT[p] || LAUNDRY_TXT.running}${at ? ` · desde ${at}` : ''}`;
}
// aviso no ecrã quando um ciclo termina (só na passagem para "pronta", não ao abrir o dashboard)
function laundryNotices(prev, next) {
  if (!prev?.devices || !next?.devices) return;
  Object.entries(next.devices).forEach(([k, d]) => {
    if (d.type === 'laundry' && d.phase === 'done' && prev.devices[k] && prev.devices[k].phase !== 'done') {
      toast(`${d.name}: ciclo terminado`, 'i-washer');
    }
  });
}
function canControl(dev) { return !!dev && !dev.offline && !dev.planned && (!READONLY.has(dev.type) || dev.type === 'laundry') && (DEMO ? !READONLY.has(dev.type) : dev.readOnly === false); }

function setDeviceState(dev, on) {
  dev.state = on;
  if (DEMO && dev.type === 'light') dev.powerW = on ? 24 : 0;   // só no ?demo=1
  if (DEMO && dev.type === 'ac') dev.powerW = on ? 580 : 0;
}
// Muda já no ecrã e confirma com o servidor. Resolve true (aceite), false (sem controlo, recusado ou
// sem resposta: o ecrã volta atrás) ou 'local' (sem servidor, só demonstração)
const sending = new Set();                        // aparelhos com um pedido em curso (a TV demora até 40 s a acordar)
// Estado pedido e ainda não confirmado: fica por cima das leituras durante o pedido e mais SETTLE_MS,
// para uma leitura antiga não fazer o botão saltar para trás. No fim vale o que o aparelho disser.
const SETTLE_MS = 15000;
const pending = new Map();                        // aparelho -> { want, real, timer }
function holdPending(st) {
  pending.forEach((p, key) => {
    const d = st.devices?.[key];
    if (!d || d.offline) return;
    p.real = d.state;
    d.state = p.want;
  });
}
function dropPending(key) { clearTimeout(pending.get(key)?.timer); pending.delete(key); }
function settlePending(key) {
  const p = pending.get(key);
  if (!p) return;
  p.timer = setTimeout(() => {
    pending.delete(key);
    const d = state.devices[key];
    if (!d || p.real === p.want) return;
    setDeviceState(d, p.real);
    updateAll();
    toast(`${d.name}: o aparelho indica ${d.state ? 'ligado' : 'desligado'}`, 'i-wifi');   // pode ter falhado, demorado ou alguém mexeu
  }, SETTLE_MS);
}
function toggleDevice(key) {
  const dev = state.devices[key];
  if (!canControl(dev)) { if (dev) toast(`${dev.name}: sem controlo`, 'i-wifi', true); return Promise.resolve(false); }
  if (sending.has(key)) { toast(`${dev.name}: já enviado, a aguardar o aparelho…`, 'i-wifi'); return Promise.resolve(null); }
  const want = !dev.state;
  if (!backendOnline && !DEMO) { toast('Sem ligação ao servidor: nada foi enviado', 'i-wifi', true); return Promise.resolve(false); }   // sem servidor não se finge o comando
  setDeviceState(dev, want);
  if (!backendOnline) { updateAll(); return Promise.resolve('local'); }
  dropPending(key);
  if (dev.type !== 'laundry') pending.set(key, { want, real: !want });
  sending.add(key);
  updateAll();
  const slow = setTimeout(() => { if (sending.has(key)) toast(`${dev.name}: a enviar… pode demorar`, 'i-wifi'); }, 3000);
  return fetch(`/api/device/${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: want })
  }).then(async r => (r.ok ? { ok: true } : { ok: false, ...(await r.json().catch(() => ({}))) }), () => ({ ok: false, detail: 'sem ligação ao servidor' })).then(({ ok, error, detail }) => {
    const cur = state.devices[key];             // o SSE pode ter trocado o objeto entretanto
    if (!ok) { dropPending(key); if (cur && cur.state === want) setDeviceState(cur, !want); }
    else settlePending(key);
    if (!ok) toast(`${dev.name}: ${detail || error || 'o comando falhou'}`, 'i-wifi', true);
    clearTimeout(slow); sending.delete(key);
    updateAll();
    return ok;
  });
}

window.changeTemp = (delta) => {
  state.climate.targetTemp = Math.min(30, Math.max(16, state.climate.targetTemp + delta));
  updateAll();

  if (backendOnline) {
    fetch('/api/climate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetTemp: state.climate.targetTemp })
    }).catch(() => {});
  }
};

// Modos de climatização (guardados no servidor em climate.mode)
document.querySelectorAll('#climate-modes button').forEach(btn => {
  btn.addEventListener('click', () => {
    state.climate.mode = btn.dataset.mode;
    updateAll();
    if (backendOnline) {
      fetch('/api/climate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: state.climate.mode })
      }).catch(() => {});
    }
  });
});

// Relógio + saudação (só DOM; não força render 3D)
function updateClock() {
  const now = new Date();
  const hh = now.getHours();
  document.getElementById('clock-time').textContent = now.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
  document.getElementById('clock-date').textContent = now.toLocaleDateString('pt-PT', { weekday: 'short', day: 'numeric', month: 'short' });
  document.getElementById('greet-hello').textContent = hh < 6 ? 'Boa noite,' : hh < 13 ? 'Bom dia,' : hh < 20 ? 'Boa tarde,' : 'Boa noite,';
}
updateClock();
setInterval(updateClock, 30000);

window.toggleActiveAC = () => {
  const key = activeFloor === '3' ? 'ac_suite' : 'ac_sala';
  toggleDevice(key);
  focusDevice(key);
};

window.toggleRoof = () => {
  showRoof = !showRoof;
  document.getElementById('roof-toggle')?.classList.toggle('active', showRoof);
  roofGroup.visible = showRoof;
  invalidateShadows();
  if (showRoof && activeFloor !== 'all') selectFloor('all');
};

const SCENE_NAMES = { em_casa: 'Em casa', cinema_suite: 'Cinema Suíte', sala: 'Modo Sala' };
const SCENE_DEVICES = {
  em_casa: ['estore_rc', 'estore_sala', 'estore_cozinha', 'estore_lavandaria', 'estore_suite', 'estore_q1', 'estore_q2', 'sanca_sala', 'candeeiro_ilha'],
  cinema_suite: ['estore_suite', 'luz_suite', 'led_painel_tv', 'ac_suite'],
  sala: ['sanca_sala', 'candeeiro_ilha', 'estore_sala']
};
var sceneBusy = false;
window.runScene = async (sceneName) => {
  const name = SCENE_NAMES[sceneName] ?? sceneName;
  if (sceneBusy) return;
  sceneBusy = true;                                             // até haver resposta
  const btn = document.querySelector(`.scene[onclick*="'${sceneName}'"]`);
  btn?.classList.remove('ran', 'failed');
  btn?.classList.add('pending');
  let done = false;
  try {
    sceneFocus(sceneName);
    // a cena corre na SmartThings (a mesma da app); só se lá não existir (404) é que o tablet liga o que controla
    let st = null;
    if (!DEMO) {
      try {
        const r = await fetch(`/api/scene/${sceneName}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(45000) });
        st = { ok: r.ok, status: r.status, ...(await r.json().catch(() => ({}))) };
      } catch (err) { st = { ok: false, detail: err?.name === 'TimeoutError' ? 'sem resposta a tempo' : 'sem ligação ao servidor' }; }
    }
    if (st?.ok) { done = true; toast(`Cena «${name}» executada na SmartThings`, 'i-check'); }
    else if (DEMO || st.status === 404) {
      const results = await Promise.all(sceneActions(sceneName));
      done = results.length > 0 && results.every(Boolean);
      if (done) toast(`Cena «${name}»`, 'i-check');
      else if (!results.length) toast(`Cena «${name}»: ${st?.detail || 'sem dispositivos instalados'}`, 'i-layers', true);
    } else toast(`Cena «${name}»: ${st.detail || st.error || 'falhou'}`, 'i-wifi', true);
  } finally {
    sceneBusy = false;
    if (btn) {
      btn.classList.remove('pending');
      void btn.offsetWidth;
      const cls = done ? 'ran' : 'failed';
      btn.classList.add(cls);
      setTimeout(() => btn.classList.remove(cls), 2000);
    }
  }
};
// liga/desliga só o que existe e se pode controlar (os planeados não chegam ao tablet)
function sceneSet(k, want) {
  const d = state.devices[k];
  if (!canControl(d)) return null;
  if (!!d.state === want) return Promise.resolve(true);
  return toggleDevice(k).then(r => r === true || r === 'local');
}
function sceneFocus(sceneName) {
  if (sceneName === 'em_casa') selectFloor('all');
  else if (sceneName === 'cinema_suite') { selectFloor('3'); focusPoint('3', [-0.4, 0.6, 5.0], [-1.5, 6.5, 7.5]); }
  else if (sceneName === 'sala') focusPoint('2', [0.9, 0.6, 4.6], [-4.0, 6.0, 7.5]);
}
function sceneActions(sceneName) {
  const plan = {
    em_casa: SCENE_DEVICES.em_casa.map(k => [k, true]),
    cinema_suite: [['estore_suite', false], ['luz_suite', false], ['led_painel_tv', true], ['ac_suite', true]],
    sala: [['sanca_sala', true], ['candeeiro_ilha', true], ['estore_sala', true]]
  }[sceneName] ?? [];
  return plan.map(([k, want]) => sceneSet(k, want)).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Transições entre pisos — maquete cortada, cada piso à sua altura real:
//  · o piso escolhido fica no sítio, com as paredes cortadas; a câmara sobe ou desce até ele;
//  · os de baixo ficam como base esbatida, com as paredes inteiras; nada entra no chão;
//  · os de cima levantam-se e desvanecem como uma tampa (e pousam de cima quando voltam);
//  · a cobertura é a primeira a sair e a última a voltar;
//  · paredes inteiras ↔ cortadas em dissolução cruzada (os vãos nunca são esmagados);
//  · tudo, câmara incluída, corre no mesmo relógio e parte do estado atual: um toque a meio
//    de uma transição continua dali, sem saltos. Nada muda de escala.
// ---------------------------------------------------------------------------
const FH = 3.1;                                   // pé-direito piso a piso
const FLOOR_Y_ALL = { 1: 0, 2: FH, 3: 2 * FH };
const GAP = 2.2;                                  // folga com que um piso de cima sai/entra
const GAP_ROOF = 2.8;
const BELOW_ALPHA = 0.5;                          // pisos por baixo do escolhido: base esbatida
function floorFinalY(p) { return FLOOR_Y_ALL[p]; }

// Corte abaixo do plinto (sempre ativo: os shaders não mudam)
renderer.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.4)];

// Estado animável: as transições interpolam estes valores a partir de onde estiverem
const fl = {};                                    // por piso: folga, opacidade, paredes, escondido
[1, 2, 3].forEach(p => {
  fl[p] = { gap: 0, alpha: 1, full: 1, cut: 0, hold: false, dx: 0, dz: 0, ry: 0 };   // dx/dz/ry: só a abertura
  exteriors[p].full.userData.fadeUnit = true;
  exteriors[p].cut.userData.fadeUnit = true;
});
const roofSt = { gap: 0, alpha: 1, ry: 0 };
let floorAnim = null;
let introWait = null;                             // a abertura à espera dos shaders (um toque cancela-a)
let viewTakenOver = false;                        // o utilizador já escolheu para onde olhar (focou ou arrastou)
const roleOf = (p, mode) => (mode === 'all' || String(p) === mode ? 'shown' : p > Number(mode) ? 'above' : 'below');

// ---- "Clack" da abertura: quando um piso trava, a junta acende a lima e a câmara dá um tremor curto ----
// Juntas: um caixilho fino à volta da planta, à altura de cada encaixe (chão do piso 1, 2, 3 e
// cobertura). O material é o mesmo tipo das sombras dos animais (básico, mapa, transparente,
// sem escrita de profundidade), para não compilar um shader novo a meio da abertura.
const SEAM_W = 6.8;
const SEAM_L = 16.1;
const SEAM_T = 0.09;                              // espessura do traço
const seamMat = new THREE.MeshBasicMaterial({
  color: 0xa8dc78, transparent: true, depthWrite: false, opacity: 0,
  map: (() => { const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); t.needsUpdate = true; return t; })()
});
const seams = [0, 1, 2, 3].map(i => {
  const ring = new THREE.Group();
  const mat = seamMat.clone();
  const bar = (w, d, x, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, SEAM_T, d), mat);
    m.position.set(x, 0, z);
    m.renderOrder = -1.85;                        // depois dos sólidos e dos vidros (RO_GLOW = -1.9)
    m.raycast = () => {};
    ring.add(m);
  };
  bar(SEAM_W, SEAM_T, 0, SEAM_L / 2);
  bar(SEAM_W, SEAM_T, 0, -SEAM_L / 2);
  bar(SEAM_T, SEAM_L, SEAM_W / 2, 0);
  bar(SEAM_T, SEAM_L, -SEAM_W / 2, 0);
  ring.position.y = i * FH + SEAM_T / 2 + 0.01;
  ring.visible = false;
  ring.userData.st = { a: 0 };
  ring.userData.mat = mat;
  scene.add(ring);
  return ring;
});
const shakes = [];                                // tremores em curso: [{ v }] somados no frame
function applySeams() {
  seams.forEach(r => {
    const a = r.userData.st.a;
    r.visible = a > 0.004;
    r.userData.mat.opacity = a;
  });
}
function clearClack() {
  seams.forEach(r => { r.userData.st.a = 0; });
  shakes.length = 0;
  applySeams();
}
const shakeY = () => shakes.reduce((s, o) => s + o.v, 0);
// curvas que começam e acabam em 0 (o valor final da faixa é `end`, não `to`)
const PULSE = { flash: k => (k < 0.12 ? k / 0.12 : Math.pow(1 - (k - 0.12) / 0.88, 1.6)), jolt: k => Math.sin(k * Math.PI * 3) * (1 - k) * (1 - k) };

// ---- Desvanecer pisos inteiros sem fantasmas nem compilações a meio ----
// Os materiais sólidos dos pisos vivem na fila transparente com opacidade 1 (igual a opaco), por
// isso desvanecer não troca de shader. Enquanto um grupo desvanece, uma pré-passagem só de
// profundidade faz com que se veja apenas a superfície mais próxima: o piso some como um objeto
// único, sem o interior a aparecer através das paredes.
// Ordem de desenho: primeiro tudo o que não está a desvanecer (sólidos, depois vidros e auréolas);
// depois cada grupo a desvanecer, do mais baixo (mais longe da câmara) para o mais alto, com a sua
// pré-passagem logo seguida da cor. Assim um piso quase invisível por cima não tapa os vidros,
// as auréolas nem as paredes em transição do piso de baixo.
const RO_SOLID = -3;
const RO_TRANSP = -2;
const RO_GLOW = -1.9;
const prepassMats = {};
const prepassMat = side => (prepassMats[side] ??= new THREE.MeshBasicMaterial({
  colorWrite: false, depthWrite: true, transparent: true, side,
  polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1
}));
const noRaycast = () => {};
function makeSolid(m) {
  if (m.userData.solid || m.transparent) return;   // vidro, empena fantasma, cortinados ficam como estão
  m.transparent = true;
  m.depthWrite = true;
  m.forceSinglePass = true;
  m.userData.solid = true;
}
function prepareSolids(root) {
  root.traverse(o => {
    if (o.userData.prepass) return;
    if (o.isSprite) { o.renderOrder = o.userData.ro0 = RO_GLOW; return; }
    if (!o.isMesh) return;
    makeSolid(o.material);
    o.renderOrder = o.userData.ro0 = o.material.userData.ro ?? (o.material.userData.solid ? RO_SOLID : RO_TRANSP);   // ro: ordem pedida pelo material
  });
}
// o recorte (alphaTest/alphaMap) não passa para a pré-passagem: esses ficam sem ela
const canPrepass = mat => mat.userData.solid && !(mat.alphaTest > 0) && !mat.alphaMap;
function fadeMesh(m, a, fading, slot) {
  if (fading && !m.userData.ownMat) {             // material próprio: os de origem são partilhados entre pisos
    makeSolid(m.material);
    const base = m.material.opacity;
    m.material = m.material.clone();
    m.material.userData.base = base;
    m.userData.ownMat = true;
    m.userData.cast = m.castShadow;
    m.userData.ro0 ??= m.material.userData.solid ? RO_SOLID : RO_TRANSP;
  }
  if (!m.userData.ownMat) return;
  const mat = m.material;
  mat.opacity = (mat.userData.base ?? 1) * a;
  if (!mat.userData.solid) { m.renderOrder = fading ? slot * 3 + 2 : m.userData.ro0; return; }
  m.renderOrder = fading ? slot * 3 + 1 : m.userData.ro0;
  m.castShadow = a > 0.35 && m.userData.cast;
  if (!canPrepass(mat)) return;
  let pp = m.userData.prepassMesh;
  if (fading && !pp) {
    pp = m.userData.prepassMesh = new THREE.Mesh(m.geometry, prepassMat(mat.side));
    Object.assign(pp, { raycast: noRaycast, matrixAutoUpdate: false });
    pp.userData.prepass = true;
    m.add(pp);
  }
  if (!pp) return;
  pp.visible = fading;
  pp.renderOrder = slot * 3;
}
function setUnitAlpha(root, a, slot = 0, force = false) {
  const fading = a < 0.999;
  if (!fading && !root.userData.fading && !force) return;
  root.userData.fading = fading;
  (function walk(o) {
    for (const c of o.children) {
      if (c.userData.fadeUnit || c.userData.prepass) continue;   // paredes: unidade própria
      if (c.isMesh) fadeMesh(c, a, fading, slot);
      else if (c.isSprite) c.renderOrder = fading ? slot * 3 + 2 : (c.userData.ro0 ?? RO_GLOW);
      if (c.children.length) walk(c);
    }
  })(root);
}

// Luzes pontuais e auréolas acompanham a opacidade do seu piso (sem cortes a meio da transição)
function floorOf(obj) {
  if (obj.userData.floor === undefined) {
    let n = obj;
    while (n && ![1, 2, 3].some(p => floorGroups[p] === n)) n = n.parent;
    obj.userData.floor = n ? [1, 2, 3].find(p => floorGroups[p] === n) : 0;
  }
  return obj.userData.floor;
}
function applyLightFade() {
  Object.values(sceneObjects).forEach(o => {
    if (!o.light || o.wantIntensity === undefined) return;
    const p = floorOf(o.light);
    const a = p ? fl[p].alpha : 1;
    o.light.intensity = o.wantIntensity * a;
    if (o.glow) o.glow.material.opacity = (o.wantGlow ?? 0) * a;
  });
}

// Posições/visibilidade a partir do estado animável
function layoutFloors() {
  const units = [];                               // [grupo, opacidade, altura]
  [1, 2, 3].forEach(p => {
    const f = fl[p];
    const g = floorGroups[p];
    const ex = exteriors[p];
    const y = (p - 1) * FH + f.gap;
    g.position.set(f.dx, y, f.dz);
    g.rotation.y = f.ry;
    g.visible = !f.hold && f.alpha > 0.004;
    ex.full.visible = f.full > 0.004;
    ex.cut.visible = f.cut > 0.004;
    if (!g.visible) return;
    units.push([g, f.alpha, y], [ex.cut, f.alpha * f.cut, y + 0.01], [ex.full, f.alpha * f.full, y + 0.02]);
  });
  const ry = roofSt.gap;
  roofSlab.position.y = ry;
  roofGroup.position.y = ry;
  roofSlab.rotation.y = roofGroup.rotation.y = roofSt.ry;
  roofSlab.visible = roofSt.alpha > 0.004;
  roofGroup.visible = (showRoof || !!floorAnim?.panels) && roofSlab.visible;
  if (roofSlab.visible) units.push([roofSlab, roofSt.alpha, ry + 3 * FH], [roofGroup, roofSt.alpha, ry + 3 * FH + 0.01]);
  // os que desvanecem são desenhados de baixo para cima (ver a nota da ordem de desenho)
  units.sort((u, v) => u[2] - v[2]);
  let slot = 0;
  units.forEach(([root, a]) => setUnitAlpha(root, a, a < 0.999 ? slot++ : 0));
  applyLightFade();
}

// Prepara a transição para `mode` e devolve a duração (ms) para a câmara voar no mesmo tempo
let lastMode = null;
const modeIdx = m => (m === 'all' ? 4 : Number(m));
function startFloorTransition(mode, instant, panels = false) {
  clockFreeze = null;
  introWait = null;
  const prev = lastMode ?? mode;
  lastMode = mode;
  const toFromAll = mode === 'all' || prev === 'all';
  const steps = Math.abs(modeIdx(mode) - modeIdx(prev));
  const D = instant ? 0 : toFromAll ? 1150 : 900 + 220 * Math.max(0, steps - 1);
  const tracks = [];
  const tw = (obj, key, to, delay, dur, ease) => {
    if (obj[key] !== to) tracks.push({ obj, key, from: obj[key], to, delay, dur, ease: EASE[ease] });
  };

  // um toque a meio da abertura: o que ainda vinha de lado ou rodado acaba de encaixar
  [fl[1], fl[2], fl[3], roofSt].forEach(f => ['dx', 'dz', 'ry'].forEach(k => f[k] !== undefined && tw(f, k, 0, 0, D * 0.6, 'move')));
  clearClack();

  const leaving = [];
  const entering = [];                            // [estado, opacidade final]
  [1, 2, 3].forEach(p => {
    const f = fl[p];
    const r1 = roleOf(p, mode);
    const aTo = r1 === 'below' ? BELOW_ALPHA : 1;
    const wTo = r1 === 'shown' && mode !== 'all' ? 0 : 1;           // paredes cortadas só no piso escolhido
    const wasVisible = floorGroups[p].visible;
    f.hold = false;
    if (!wasVisible) {
      if (r1 === 'above') { f.alpha = 0; f.hold = true; return; }   // não atravessa a vista
      f.full = wTo;                                                  // pousa de cima, já com as paredes certas
      f.cut = 1 - wTo;
      f.gap = GAP;
      f.alpha = 0;
      entering.push([f, aTo]);
      return;
    }
    if (r1 === 'above') { leaving.push(f); return; }
    tw(f, 'gap', 0, 0, D, 'move');
    tw(f, 'alpha', aTo, 0, D * 0.5, 'fade');
    tw(f, 'full', wTo, D * 0.18, D * 0.6, 'fade');
    tw(f, 'cut', 1 - wTo, D * 0.18, D * 0.6, 'fade');
  });
  // cobertura: sai primeiro, volta por último
  if (mode === 'all') {
    if (!roofSlab.visible) { roofSt.gap = GAP_ROOF; roofSt.alpha = 0; }
    entering.push([roofSt, 1]);
  } else if (roofSlab.visible) {
    leaving.unshift(roofSt);
  } else {
    roofSt.alpha = 0;
  }
  leaving.sort((a, b) => (b === roofSt) - (a === roofSt) || fl3idx(b) - fl3idx(a));
  // Entre pisos a pilha arranca devagar: quem sai desvanece ao ritmo da deslocação, para o
  // palco nunca ficar vazio; na vista Casa o piso que fica já ocupa a cena e a saída é mais viva.
  const fadeOut = toFromAll ? 0.45 : 0.68;
  leaving.forEach((f, i) => {
    const d = D * 0.06 * i;
    tw(f, 'gap', f === roofSt ? GAP_ROOF : GAP, d, D * 0.75, 'lift');
    tw(f, 'alpha', 0, d + (toFromAll ? 0 : D * 0.08), D * fadeOut, 'fade');
  });
  entering.forEach(([f, aTo], i) => {
    const d = D * ((toFromAll ? 0.14 : 0.06) + 0.09 * i);
    tw(f, 'gap', 0, d, D * 0.8, 'land');
    tw(f, 'alpha', aTo, d, D * 0.5, 'fade');
  });

  const total = tracks.reduce((m, tr) => Math.max(m, tr.delay + tr.dur), 0);
  document.body.classList.add('floor-anim');
  floorAnim = { tracks, t0: performance.now(), dur: total, D, mode, panels };
  if (instant || total === 0) finishFloorAnim();
  else layoutFloors();
  return D;
}
const fl3idx = f => [1, 2, 3].find(p => fl[p] === f) ?? 4;
function finishFloorAnim() {
  const fa = floorAnim;
  fa.tracks.forEach(tr => { tr.obj[tr.key] = tr.end ?? tr.to; });
  [1, 2, 3].forEach(p => { if (roleOf(p, fa.mode) === 'above') fl[p].hold = true; });
  floorAnim = null;
  shakes.length = 0;
  layoutFloors();
  applySeams();
  document.body.classList.remove('floor-anim');
  invalidateShadows();
  fa.onDone?.();
}
function stepFloorAnim() {
  const fa = floorAnim;
  const t = animClock() - fa.t0;
  let done = true;
  for (const tr of fa.tracks) {
    const k = tr.dur > 0 ? THREE.MathUtils.clamp((t - tr.delay) / tr.dur, 0, 1) : 1;
    if (k < 1) done = false;
    tr.obj[tr.key] = tr.from + (tr.to - tr.from) * tr.ease(k);
  }
  layoutFloors();
  applySeams();
  if (done && clockFreeze === null) finishFloorAnim();
  else invalidateShadows();
}
// Depuração: ?from=1&to=all&animt=0.4 congela a transição a 40 % da duração real;
// na consola, __tr.seek(0.6) salta para outro instante e __tr.play() retoma.
const ANIM_FREEZE = (v => v !== null && v.trim() !== '' && Number.isFinite(+v) ? THREE.MathUtils.clamp(+v, 0, 1) : null)(qs.get('animt'));
window.__tr = {
  seek(k) { if (floorAnim) { clockFreeze = floorAnim.t0 + k * floorAnim.dur; requestRender(); } },
  play() { clockFreeze = null; requestRender(); },
  get dur() { return floorAnim?.dur ?? 0; },
  get seams() { return seams.map(r => +r.userData.st.a.toFixed(2)); },   // brilho das juntas da abertura
  get shake() { return +shakeY().toFixed(3); },                          // tremor da câmara (m)
  get programs() { return renderer.info.programs?.length ?? 0; }   // shaders compilados até agora
};

// a última vista escolhida neste aparelho (o tablet e o PC têm cada um a sua). Só conta a escolha
// nos botões dos pisos: cenas, dispositivos focados, a cobertura e o modo ambiente mudam a vista
// sem que o utilizador a tenha escolhido
const VIEW_KEY = 'domo.view';
function selectFloor(mode, { fly: doFly = true, instant = false } = {}) {
  activeFloor = mode;
  document.querySelectorAll('.floor-btn').forEach(b => b.classList.toggle('active', b.dataset.floor === mode));

  const titles = {
    all: ['Casa completa', '3 pisos · 255,9 m² · jardim 35 m²'],
    1: ['Piso 1 · R/C', 'Hall, Sala Comum, WC & Garagem'],
    2: ['Piso 2', 'Sala, Cozinha, IS & Lavandaria'],
    3: ['Piso 3', 'Suíte, Quarto de Vestir, 2 IS & 2 Quartos']
  };
  document.getElementById('room-title').textContent = titles[mode][0];
  document.getElementById('room-sub').textContent = titles[mode][1];
  const rt = document.querySelector('.room-titles');
  rt.classList.remove('swap');
  if (!instant) { void rt.offsetWidth; rt.classList.add('swap'); }
  document.getElementById('ac-zone-label').textContent = mode === '3' ? 'Suíte' : 'Sala';

  const panels = showRoof;                         // os painéis saem com a cobertura
  if (mode !== 'all') {
    showRoof = false;
    document.getElementById('roof-toggle')?.classList.remove('active');
  }
  const D = startFloorTransition(mode, instant || qs.get('anim') === '0', panels);
  if (doFly || instant) flyTo(VIEWS[mode].pos, VIEWS[mode].target, instant, D || null);
  invalidateShadows();
  updateAll();
  return D;
}

document.querySelectorAll('.floor-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    selectFloor(btn.dataset.floor);
    try { localStorage.setItem(VIEW_KEY, btn.dataset.floor); } catch { /* modo privado: fica a predefinida */ }
  });
});

const ICONS = {
  light: 'i-bulb', blind: 'i-blind', ac: 'i-snow', charger: 'i-plug', camera: 'i-cam', lock: 'i-lock',
  heater: 'i-heat', switch: 'i-paw', curtain: 'i-curtain', vacuum: 'i-robot', hub: 'i-hub', solar: 'i-sun',
  tv: 'i-tv', laundry: 'i-washer'
};
function deviceIcon(key, d) {
  if (key === 'portao_garagem') return 'i-car';
  if (key === 'led_painel_tv') return 'i-tv';
  return ICONS[d.type] || 'i-bulb';
}
const kw = w => `${(w / 1000).toFixed(2).replace('.', ',')} kW`;
const tempTxt = (v, unit) => (v == null ? '—' : `${Number(v).toFixed(1)}${unit}`);
function deviceMeta(d) {
  if (d.virtual) return `${deviceMetaBase(d)} · virtual`;
  return deviceMetaBase(d);
}
function deviceMetaBase(d) {
  if (!d.link && !DEMO) return 'Sem ligação';
  if (d.offline) return 'Sem ligação';
  switch (d.type) {
    case 'blind': return d.state ? 'Aberto' : 'Fechado';
    case 'charger': return d.state ? `A carregar · ${kw(d.powerW)}` : 'Parado';
    case 'camera': return d.state ? 'Movimento detetado' : 'Nenhum movimento';
    case 'lock': return d.state ? 'Trancada' : 'Destrancada';
    case 'heater': return `${d.tempC == null ? '' : `${d.tempC.toFixed(1).replace('.', ',')} °C · `}${d.state ? 'Ligada' : 'Desligada'}`;
    case 'curtain': return d.state ? 'Aberta' : 'Fechada';
    case 'vacuum': return d.state ? 'A aspirar' : 'Na base';
    case 'hub': return 'Ligado';
    case 'solar': return `A produzir · ${kw(d.genW ?? 0)}`;
    case 'switch': return d.state ? 'Ligado' : 'Desligado';
    case 'tv': return d.state ? (d.media ? `Ligada · ${d.media}` : 'Ligada') : 'Desligada';
    case 'laundry': return laundryText(d);
    default: return d.state ? (d.powerW ? `${d.powerW} W` : 'Ligado') : 'Desligado';
  }
}
// Os cartões são criados quando muda o piso ou o conjunto de dispositivos e depois só atualizados no
// sítio: assim os controlos animam e a entrada escalonada não se repete a cada atualização do servidor.
// Cada tipo tem o seu controlo; tocar no resto do cartão mostra o dispositivo no 3D e
// 3 toques rápidos põem-no/tiram-no do acesso rápido.
const TOGGLE_TYPES = new Set(['light', 'switch', 'ac', 'heater', 'tv']);
const CTL_LABEL = {
  blind: d => (d.state ? 'Fechar' : 'Abrir'),
  lock: d => (d.state ? 'Destrancar' : 'Trancar'),
  charger: d => (d.state ? 'Pausar' : 'Retomar'),
  vacuum: d => (d.state ? 'Para a base' : 'Limpar'),
  laundry: d => (d.phase === 'paused' ? 'Retomar' : ['idle', 'done'].includes(d.phase) ? 'Iniciar' : 'Pausar')
};
function setDevice(key, want) {
  const d = state.devices[key];
  if (!d || !!d.state === want) return;
  quickAction(key);
}
function deviceTile(key, d) {
  const tile = document.createElement('div');
  tile.setAttribute('role', 'button');
  tile.tabIndex = 0;
  const ctl = canControl(d);
  tile.dataset.key = key;
  tile.className = `dev-tile t-${d.type} ${d.offline ? 'offline' : ''} ${d.planned ? 'planned' : ''}`;
  let top = '';
  let bottom = '';
  if (d.planned) top = '<span class="dev-badge">Planeado</span>';
  else if (!d.link && !DEMO) top = '<span class="dev-badge warn">Sem ligação</span>';
  else if (TOGGLE_TYPES.has(d.type) && ctl) top = '<button class="ctl-toggle" aria-label="Ligar/desligar"><svg><use href="#i-power"/></svg></button>';
  else if (d.type === 'camera') bottom = '<button class="ctl-pill" data-act="view"><svg><use href="#i-cam"/></svg>Ver</button>';
  else if (d.type === 'laundry') bottom = `${ctl ? '<button class="ctl-pill" data-act="main"><span class="ctl-txt"></span></button>' : ''}<button class="ctl-pill" data-act="st"><svg><use href="#i-arrow"/></svg>Abrir SmartThings</button>`;
  else if (d.type === 'curtain' && ctl) bottom = '<div class="ctl-seg"><button data-act="open">Abrir</button><button data-act="close">Fechar</button></div>';
  else if (CTL_LABEL[d.type] && ctl) {
    bottom = `<button class="ctl-pill${d.hold ? ' hold' : ''}" data-act="main">${d.hold ? '<svg class="ctl-ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="29" pathLength="100"/></svg>' : ''}<span class="ctl-txt"></span></button>`;
  } else if (READONLY.has(d.type)) top = '<span class="dev-badge ok">Sensor</span>';
  else if (d.readOnly && d.link === 'smartthings') top = '<span class="dev-badge" title="Só leitura: controla na app SmartThings">SmartThings</span>';
  else if (d.readOnly && d.link === 'gancho') top = '<span class="dev-badge" title="Só leitura: estado pelas rotinas SmartThings">Rotinas</span>';
  tile.innerHTML = `
    <div class="dev-top">
      <span class="dev-ic"><svg><use href="#${deviceIcon(key, d)}"/></svg></span>
      ${top}
    </div>
    <div>
      <div class="dev-name">${esc(d.name)}</div>
      <div class="dev-meta"></div>
    </div>
    ${bottom ? `<div class="dev-ctl">${bottom}</div>` : ''}
    <span class="quick-pin" title="No acesso rápido"><svg><use href="#i-pin"/></svg></span>`;

  // controlos (param a propagação: não contam como toque no cartão)
  const stop = el => el && ['pointerdown', 'pointerup', 'click'].forEach(ev => el.addEventListener(ev, e => e.stopPropagation()));
  const tg = tile.querySelector('.ctl-toggle');
  if (tg) { stop(tg); tg.addEventListener('click', () => toggleDevice(key)); }
  const main = tile.querySelector('[data-act="main"]');
  if (main) {
    stop(main);
    if (d.hold) bindHold(main, () => quickAction(key), key);
    else main.addEventListener('click', () => quickAction(key));
  }
  tile.querySelectorAll('[data-act="open"],[data-act="close"]').forEach(btn => {
    stop(btn);
    btn.addEventListener('click', () => setDevice(key, btn.dataset.act === 'open'));
  });
  const st = tile.querySelector('[data-act="st"]');
  if (st) { stop(st); st.addEventListener('click', openSmartThings); }
  const view = tile.querySelector('[data-act="view"]');
  if (view) { stop(view); view.addEventListener('click', () => focusDevice(key)); }

  // o resto do cartão: mostra no 3D (e abre a ficha, se houver mais que ver); 3 toques = acesso rápido
  bindTaps(tile, () => { focusDevice(key); if (hasSheet(state.devices[key])) openSheet(key); }, () => toggleQuick(key));
  fillTile(tile, key, d);
  return tile;
}
function fillTile(tile, key, d) {
  tile.classList.toggle('active', !!d.state && !d.offline);
  tile.classList.toggle('done', d.type === 'laundry' && d.phase === 'done' && !d.offline);
  tile.classList.toggle('pinned', isQuick(key));
  tile.querySelector('.dev-meta').textContent = `${d.room && activeFloor === 'all' ? `${d.room} · ` : ''}${deviceMeta(d)}`;
  const txt = tile.querySelector('.ctl-txt');
  if (txt) txt.textContent = (d.hold ? 'Manter · ' : '') + CTL_LABEL[d.type](d);
  const seg = tile.querySelectorAll('.ctl-seg button');
  if (seg.length) {
    seg[0].classList.toggle('on', !!d.state);
    seg[1].classList.toggle('on', !d.state);
  }
}

// Toques: 1 toque → ação (com pequeno atraso só se o cartão também aceitar 3 toques);
// 3 toques em < 0,7 s → ação alternativa (acesso rápido)
function bindTaps(el, onTap, onTriple, { delay = 0 } = {}) {
  let n = 0;
  let t0 = 0;
  let timer = 0;
  el.addEventListener('click', () => {
    const now = performance.now();
    if (now - t0 > 700) n = 0;
    if (n === 0) t0 = now;
    n++;
    clearTimeout(timer);
    if (n >= 3) { n = 0; navigator.vibrate?.(25); onTriple(); return; }
    if (n === 1) {
      if (delay) timer = setTimeout(() => { if (n === 1) onTap(); n = 0; }, delay);
      else onTap();
    }
  });
}

// Acesso rápido escolhido no tablet (settings.quickKeys); sem escolha, usa "quick" do devices.json
function quickKeys() {
  if (Array.isArray(settings?.quickKeys)) return settings.quickKeys.filter(k => state.devices[k] && !state.devices[k].planned);
  return Object.entries(state.devices).filter(([, d]) => d.quick && !d.planned).map(([k]) => k);
}
const isQuick = key => quickKeys().includes(key);
function toggleQuick(key) {
  const d = state.devices[key];
  if (!d || d.planned) { toast('Dispositivos planeados não entram no acesso rápido', 'i-pin', true); return; }
  const list = quickKeys();
  const had = list.includes(key);
  if (!had && list.length >= 6) { toast('O acesso rápido tem no máximo 6 cartões — retira um primeiro (3 toques)', 'i-pin', true); return; }
  settings.quickKeys = had ? list.filter(k => k !== key) : [...list, key];
  saveSettings(['quickKeys']);
  quickSig = null;
  renderQuick();
  updateAll();
  toast(`${d.short || d.name}: ${had ? 'retirado do' : 'adicionado ao'} acesso rápido`, 'i-pin');
}
const tileSig = list => list.map(([k, d]) => `${k}:${d.type}${d.planned ? 1 : 0}${d.offline ? 1 : 0}${d.hold ? 1 : 0}${d.link || '-'}${d.readOnly ? 1 : 0}`).join(',');

// Aviso curto de confirmação (cenas, porta, portão)
let toastTimer = 0;
function toast(msg, icon = 'i-check', error = false) {
  const el = document.getElementById('toast');
  el.classList.toggle('err', error);
  el.innerHTML = `<span class="toast-ic"><svg><use href="#${icon}"/></svg></span><span>${esc(msg)}</span>`;
  el.classList.remove('show');
  void el.offsetWidth;                            // reinicia a animação de entrada
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

// Manter premido para confirmar (porta e portão): um toque acidental no tablet de parede não abre nada
const HOLD_MS = 650;
function bindHold(el, onDone, key) {
  let timer = 0;
  const stop = () => { clearTimeout(timer); timer = 0; el.classList.remove('holding'); };
  el.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;   // só o botão principal
    el.classList.add('holding');
    focusDevice(key);                             // a câmara vai logo até à porta/portão enquanto se mantém premido
    timer = setTimeout(() => {
      timer = 0;
      el.classList.remove('holding');
      el.classList.add('fired');
      setTimeout(() => el.classList.remove('fired'), 600);
      navigator.vibrate?.(18);
      onDone();
    }, HOLD_MS);
  });
  el.addEventListener('pointerup', () => {
    if (!timer) return;
    stop();
    const d = state.devices[key];
    toast(`Mantenha premido para ${QUICK_VERB[d.type]?.(d) ?? 'confirmar'}`, 'i-hand');
  });
  el.addEventListener('click', (e) => { if (e.detail === 0) onDone(); });   // Enter/Espaço (teclado no PC): ação deliberada
  el.addEventListener('pointerleave', stop);
  el.addEventListener('pointercancel', stop);
  el.addEventListener('contextmenu', e => e.preventDefault());   // toque longo no Android abriria o menu
}

// Acesso rápido: dispositivos reais marcados "quick" (config/devices.json)
const QUICK_NAME = { lock: 'Porta', blind: 'Portão', charger: 'Carro', heater: 'Água quente' };
const QUICK_VERB = {
  lock: d => (d.state ? 'destrancar' : 'trancar'),
  blind: d => (d.state ? 'fechar' : 'abrir')
};
// "Pedido enviado", não "feito": o servidor aceita o comando mas ainda não tem driver para os
// dispositivos SmartThings (server.js, dispatchHardwareCommand), por isso nada confirma que a
// porta trancou. Quando houver driver com resposta, estes textos podem passar a confirmar.
const QUICK_DONE = {
  lock: d => [`Porta: pedido para ${d.state ? 'trancar' : 'destrancar'} enviado`, d.state ? 'i-lock' : 'i-unlock'],
  blind: d => [`Portão: pedido para ${d.state ? 'abrir' : 'fechar'} enviado`, 'i-car'],
  charger: d => [`Carro: pedido para ${d.state ? 'retomar' : 'pausar'} o carregamento enviado`, 'i-plug'],
  heater: d => [`Água quente: pedido para ${d.state ? 'ligar' : 'desligar'} enviado`, 'i-heat']
};
function quickMeta(d) {
  if (!d.link && !DEMO) return 'Sem ligação';
  if (d.offline) return 'Sem ligação';
  switch (d.type) {
    case 'lock': return d.state ? 'Trancada' : 'Destrancada';
    case 'blind': return d.state ? 'Aberto' : 'Fechado';
    case 'charger': return d.state ? kw(d.powerW) : 'Parado';
    case 'heater': return d.tempC == null ? (d.state ? 'Ligada' : 'Desligada') : `${d.tempC.toFixed(0)} °C`;
    case 'laundry': return LAUNDRY_TXT[d.phase] || (d.state ? LAUNDRY_TXT.running : LAUNDRY_TXT.idle);
    default: return deviceMeta(d);
  }
}
// O aviso só sai depois de o servidor aceitar o pedido (e diz que foi enviado, ver QUICK_DONE)
async function quickAction(key) {
  const want = !state.devices[key]?.state;
  const res = await toggleDevice(key);
  if (res === false || res === null) return;   // toggleDevice já disse o porquê
  const d = { ...state.devices[key], state: want };   // o aviso diz o que foi pedido, não a última leitura
  const [msg, icon] = QUICK_DONE[d.type]?.(d) ?? [`${d.name}: ${d.state ? 'ligado' : 'desligado'}`, 'i-check'];
  toast(res === 'local' ? `${msg} · sem servidor` : msg, icon);
}
let quickSig = null;
function renderQuick() {
  const list = quickKeys().map(k => [k, state.devices[k]]);
  const grid = document.getElementById('quick-grid');
  const sig = tileSig(list);
  if (sig !== quickSig) {
    quickSig = sig;
    grid.innerHTML = '';
    list.forEach(([key, d], i) => {
      const b = document.createElement('button');
      b.className = `quick t-${d.type}${d.hold && canControl(d) ? ' hold' : ''}`;
      b.dataset.key = key;
      b.style.setProperty('--i', i);
      b.innerHTML = `
        <span class="quick-ic">
          ${d.hold && canControl(d) ? '<svg class="quick-ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="29" pathLength="100"/></svg>' : ''}
          <svg class="quick-glyph"><use href="#${d.type === 'lock' ? 'i-lock' : deviceIcon(key, d)}"/></svg>
        </span>
        <span class="quick-name">${esc(d.short || QUICK_NAME[d.type] || d.name)}</span>
        <span class="quick-meta"></span>`;
      // 3 toques retiram-no do acesso rápido; no toque simples espera um instante para não
      // disparar a ação quando a intenção é tocar 3 vezes
      if (d.type === 'laundry') bindTaps(b, openSmartThings, () => toggleQuick(key), { delay: 320 });
      else if (!canControl(d)) bindTaps(b, () => focusDevice(key), () => toggleQuick(key));
      else if (d.hold) { bindHold(b, () => quickAction(key), key); bindTaps(b, () => {}, () => toggleQuick(key)); }
      else bindTaps(b, () => quickAction(key), () => toggleQuick(key), { delay: 320 });
      grid.appendChild(b);
    });
    document.querySelector('.quick-card').hidden = !list.length;
  }
  grid.querySelectorAll('.quick').forEach(b => {
    const d = state.devices[b.dataset.key];
    b.classList.toggle('active', !!d.state && !d.offline);
    b.querySelector('.quick-meta').textContent = quickMeta(d);
    if (d.type === 'lock') b.querySelector('.quick-glyph use').setAttribute('href', d.state ? '#i-lock' : '#i-unlock');
  });
}

// Perfil horário (24 valores kWh). Usa state.energy.history quando o servidor o fornecer.
function drawEnergyChart() {
  const svg = document.getElementById('energy-chart');
  const hist = Array.isArray(state.energy?.history) && state.energy.history.length === 24 ? state.energy.history : null;
  document.getElementById('energy-note').textContent = hist ? (state.energy.simulated ? 'consumo por hora · simulado' : '') : 'sem dados · liga o inversor/contador ao HA';
  if (!hist) { svg.innerHTML = ''; return; }
  const data = hist;
  // Agrega em 8 blocos de 3 h → degraus
  const blocks = [];
  for (let i = 0; i < 24; i += 3) blocks.push(data[i] + data[i + 1] + data[i + 2]);
  const max = Math.max(...blocks) || 1;
  const W = 260, H = 96, bw = W / blocks.length;
  const y = v => H - 8 - (v / max) * (H - 22);
  let d = `M 0 ${y(blocks[0]).toFixed(1)}`;
  blocks.forEach((v, i) => { d += ` H ${(i * bw).toFixed(1)} V ${y(v).toFixed(1)} H ${((i + 1) * bw).toFixed(1)}`; });
  const avg = blocks.reduce((a, b) => a + b, 0) / blocks.length;
  const peaks = blocks.map((v, i) => ({ v, i })).filter(o => o.v >= avg * 1.15);
  const nowBlock = Math.min(7, Math.floor(new Date().getHours() / 3));
  svg.innerHTML = `
    <defs>
      <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="rgba(191,229,154,0.10)"/><line x1="0" y1="0" x2="0" y2="6" stroke="#bfe59a" stroke-width="2.2"/>
      </pattern>
      <linearGradient id="hatchFade" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="0.15"/>
      </linearGradient>
      <mask id="fade"><rect width="${W}" height="${H}" fill="url(#hatchFade)"/></mask>
    </defs>
    ${peaks.map(o => `<rect x="${(o.i * bw + 3).toFixed(1)}" y="${y(o.v).toFixed(1)}" width="${(bw - 6).toFixed(1)}" height="${(H - y(o.v)).toFixed(1)}" fill="url(#hatch)" mask="url(#fade)" rx="3"/>`).join('')}
    <path d="${d}" stroke="rgba(255,255,255,0.55)" stroke-width="1.2" fill="none" stroke-dasharray="3 3"/>
    ${blocks.map((v, i) => `<circle cx="${((i + 0.5) * bw).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.6" fill="${i === nowBlock ? '#bfe59a' : 'rgba(255,255,255,0.85)'}"/>`).join('')}
    ${peaks.map(o => `<line x1="${(o.i * bw + 3).toFixed(1)}" x2="${((o.i + 1) * bw - 3).toFixed(1)}" y1="${y(o.v).toFixed(1)}" y2="${y(o.v).toFixed(1)}" stroke="#bfe59a" stroke-width="2"/>`).join('')}
  `;
}

let gridSig = '';
const tileEls = new Map();
let floorChosen = false;
function updateAll() {
  if (DEMO) demoApply();
  if (!floorChosen && backendOnline && Object.keys(state.devices).length) {   // ecrã inicial: não abrir num piso vazio
    floorChosen = true;
    const n = { 1: 0, 2: 0, 3: 0 };
    Object.values(state.devices).forEach(d => { if (!d.planned && n[d.floor] != null) n[d.floor]++; });
    const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
    if (activeFloor !== 'all' && n[activeFloor] === 0 && n[best] > 0) selectFloor(best, { instant: true });
  }
  if (typeof renderSheet === 'function') renderSheet();
  Object.entries(sceneObjects).forEach(([k, o]) => {     // o que não está na SmartThings nem no HA não se desenha
    if (o.mesh && !k.startsWith('pet_')) { const v = EDIT_PINS || !hiddenAppliances.has(k); if (o.mesh.visible !== v || (o.root && o.root.visible !== v)) { o.mesh.visible = v; if (o.root) o.root.visible = v; invalidateShadows(); } }
  });                          // o servidor não desfaz o modo de teste
  const c = state.climate;
  document.getElementById('target-temp').textContent = c.targetTemp.toFixed(1);

  ['luz_sala_rc', 'luz_wc_rc', 'luz_lavandaria', 'candeeiro_ilha', 'sanca_sala', 'led_painel_tv', 'luz_suite'].forEach(k => {
    if (!sceneObjects[k] || !sceneObjects[k].light) return;
    const on = !!state.devices[k]?.state && !state.devices[k]?.offline;   // sem dispositivo (planeado) = apagada
    const o = sceneObjects[k];
    o.wantIntensity = on ? o.baseIntensity * (1 + 0.8 * nightFactor) : 0;
    // modo leve + vista "Casa": sem luzes pontuais (o brilho fica a cargo do emissivo + auréolas)
    o.light.visible = !(LOW && activeFloor === 'all');
    o.mesh.material.emissiveIntensity = on ? (k === 'led_painel_tv' ? 1 : 1.8) : 0.08;
    o.wantGlow = on ? 0.35 + 0.5 * nightFactor : 0;
  });
  applyLightFade();

  // LED da Wallbox: lima a carregar, branco suave em repouso
  const wbo = sceneObjects.wallbox_eqe;
  if (wbo?.led) {
    const charging = !!state.devices.wallbox_eqe?.state;
    wbo.led.material.color.setHex(charging ? 0xbfe59a : 0xe8eef2);
    wbo.led.material.emissive.setHex(charging ? 0xbfe59a : 0xe8eef2);
    wbo.led.material.emissiveIntensity = charging ? 2.4 : 0.6;
  }

  Object.entries(state.devices).forEach(([k, d]) => {
    const o = sceneObjects[k];
    if (!o?.mesh?.material?.emissive) return;
    const on = !!d.state && (!d.offline || DEMO);
    if (d.type === 'ac') {
      o.mesh.material.emissive.setHex(on ? 0x38bdf8 : 0x000000);
      o.mesh.material.emissiveIntensity = on ? 0.85 : 0;
    } else if (d.type === 'tv') {                  // ecrã aceso
      o.mesh.material.emissive.setHex(on ? 0x6f8fb8 : 0x000000);
      o.mesh.material.emissiveIntensity = on ? 0.9 : 0;
    }
  });

  // Clima: arco do AC do piso ativo + anel de conforto
  const acKey = activeFloor === '3' ? 'ac_suite' : 'ac_sala';
  const acOn = !!state.devices[acKey]?.state;
  const mode = c.mode || 'auto';
  const modeName = { auto: 'Auto', frio: 'Frio', calor: 'Calor', eco: 'Eco' }[mode];
  document.getElementById('ac-power-btn').classList.toggle('off', !acOn);
  const acPlanned = !!state.devices[acKey]?.planned;
  document.getElementById('ac-power-btn').disabled = acPlanned;
  document.getElementById('ac-state').textContent = acPlanned ? 'AC planeado · ainda não instalado' : acOn ? `Ligado · ${modeName}` : 'Desligado';
  const arc = document.querySelector('.arc');
  arc.classList.toggle('off', !acOn);
  const pos = (c.targetTemp - 16) / 14 * 100;          // 16–30 °C ao longo do arco
  const seg = 22;
  const start = THREE.MathUtils.clamp(pos - seg / 2, 0, 100 - seg);
  const arcFill = document.getElementById('arc-fill');
  arcFill.style.strokeDasharray = `${seg} 100`;
  arcFill.style.strokeDashoffset = `${-start}`;
  document.getElementById('ring-fill').style.strokeDasharray = `${c.indoorTemp == null ? 0 : THREE.MathUtils.clamp((c.indoorTemp - 10) / 20 * 100, 2, 100)} 100`;
  document.getElementById('indoor-temp').textContent = tempTxt(c.indoorTemp, '°');
  document.getElementById('ring-target').textContent = Object.values(state.devices).some(d => d.type === 'ac' && !d.planned)
    ? `Alvo ${c.targetTemp.toFixed(1)} °C` : 'Interior';
  document.getElementById('humidity').textContent = c.humidity == null ? 'sem sensor' : `${c.humidity}% HR`;
  document.getElementById('chip-temp').textContent = tempTxt(c.indoorTemp, ' °C');
  document.getElementById('chip-hum').textContent = c.humidity == null ? '—' : `${c.humidity}%`;
  document.getElementById('chip-temp').closest('.chip-row').hidden = c.indoorTemp == null && c.humidity == null;   // sem sensores não há chips com traços
  document.querySelectorAll('#climate-modes button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));

  // Energia
  const e = state.energy;
  document.getElementById('energy-kwh').textContent = e.todayKwh == null ? '—' : e.todayKwh.toFixed(1);
  document.getElementById('solar-kw').textContent = e.solarKw == null ? '—' : kw(e.solarKw * 1000);
  if (OPERATOR) drawEnergyChart();

  // Dispositivos do piso ativo: reais primeiro, "planeados" numa secção à parte
  const grid = document.getElementById('devices-grid');
  const devs = Object.entries(state.devices);
  const solar = state.devices.solar_fv;
  if (energySim) {                                   // simulação (sem inversor/contador)
    if (solar) solar.genW = Math.round(energySim.snap.solarW);
    e.simulated = true;
  }
  // sem inversor ligado o solar é 0 (ainda não há painéis a medir), não um valor de exemplo
  e.solarKw = solar && (solar.link || energySim) && solar.genW != null && !solar.offline ? solar.genW / 1000 : 0;
  let loadW = 0;                                     // soma do que os dispositivos medem (sem base inventada)
  devs.forEach(([, d]) => { if (!d.planned && !d.offline && d.state !== false) loadW += d.powerW || 0; });   // desligado: a última potência lida é antiga
  if (energySim) loadW = Math.round(energySim.snap.loadW);
  const onFloor = ([, d]) => activeFloor === 'all' || d.floor === activeFloor;
  const real = devs.filter(([, d]) => !d.planned).filter(onFloor).sort((a, b) => (a[1].offline ? 1 : 0) - (b[1].offline ? 1 : 0));   // offline vai para o fim
  const planned = [];                                // planeados: só no /admin
  const shown = real.length;
  const onCount = real.filter(([, d]) => d.state && !d.offline && !READONLY.has(d.type)).length;
  const sig = `${activeFloor}|${tileSig(real)}|${tileSig(planned)}`;
  if (sig !== gridSig) {
    gridSig = sig;
    grid.innerHTML = '';
    tileEls.clear();
    let i = 0;
    const add = ([key, d]) => {
      const t = deviceTile(key, d);
      t.style.setProperty('--i', i++);
      t.classList.add('enter');
      grid.appendChild(t);
      tileEls.set(key, t);
    };
    real.forEach(add);
    if (!real.length) {                              // piso sem aparelhos ligados: estado calmo em vez de "0"
      const e = document.createElement('div');
      e.className = 'dev-empty';
      e.innerHTML = `<svg><use href="#i-home"/></svg><b>${activeFloor === 'all' ? 'Ainda sem aparelhos ligados' : 'Nada para controlar neste piso'}</b><span>Os aparelhos aparecem aqui quando forem ligados ao Home Assistant ou à SmartThings.</span>`;
      grid.appendChild(e);
    }
    if (planned.length) {
      const h = document.createElement('div');
      h.className = 'grid-sep enter';
      h.style.setProperty('--i', i++);
      h.innerHTML = `<span>Planeados</span><span class="muted">${planned.length} · ainda não instalados</span>`;
      grid.appendChild(h);
      planned.forEach(add);
    }
  } else {
    tileEls.forEach((t, key) => fillTile(t, key, state.devices[key]));
  }
  renderQuick();
  const anyAC = devs.some(([, d]) => d.type === 'ac' && !d.planned);
  document.body.classList.toggle('no-ac', !anyAC);
  document.body.classList.toggle('no-climate', !anyAC && state.climate.indoorTemp == null);   // sem sensor nem AC o cartão do clima só tem traços
  document.querySelector('.zone-card').classList.toggle('planned', acPlanned);
  const car = state.devices.wallbox_eqe;
  document.getElementById('solar-seg').hidden = !(energySim || solar?.link);
  document.getElementById('cost-seg').hidden = !(state.cost && !energySim);
  if (state.cost) document.getElementById('cost-today').textContent = fmtEur(state.cost.today.eur);
  if (!energySim && document.body.classList.contains('energy-open')) renderCost();
  document.getElementById('car-seg').hidden = !(car?.state && !car.offline);
  if (car) document.getElementById('car-kw').textContent = kw(car.powerW || 0);
  document.getElementById('dev-count').textContent = `${shown}`;
  document.getElementById('chip-on').textContent = `${onCount} ativo${onCount === 1 ? '' : 's'}`;
  const measured = energySim || devs.some(([, d]) => !d.offline && d.link && d.powerW != null && d.type !== 'solar');
  document.getElementById('load-w').textContent = measured ? `${loadW} W` : '—';
  document.getElementById('solar-kw').textContent = e.solarKw == null ? '—' : kw(e.solarKw * 1000);
  document.getElementById('conn-status').classList.toggle('offline', !backendOnline);
  stNotice();
  applyPins();
  pinEditUI();
  updateLabelContent();
  requestRender();
  document.querySelectorAll('.dev-tile[data-key], .quick[data-key]').forEach(b => b.classList.toggle('sending', sending.has(b.dataset.key)));
}

// ---------------------------------------------------------------------------
// Etiquetas flutuantes presas ao 3D (posição atualizada só quando há render)
// ---------------------------------------------------------------------------
const LABELS = [
  { id: 'solar', key: 'solar_fv', floors: ['all'], icon: 'i-sun', dy: 0.2, text: d => `<b>Solar</b><span>${kw(d.genW ?? 0)}</span>`, on: d => (d.genW ?? 0) > 0 },
  { id: 'portao', key: 'portao_garagem', floors: ['all', '1'], icon: 'i-car', text: d => `<b>Portão</b><span>${d.state ? 'Aberto' : 'Fechado'}</span>` },
  { id: 'wallbox', key: 'wallbox_eqe', floors: ['1'], icon: 'i-plug', text: d => `<b>Wallbox</b><span>${d.state ? kw(d.powerW || 0) : 'Parado'}</span>` },
  { id: 'porta', key: 'porta_entrada', floors: ['all', '1'], icon: 'i-lock', text: d => `<b>Porta</b><span>${d.state ? 'Trancada' : 'Destrancada'}</span>`, on: d => d.state },
  { id: 'aqs', key: 'bomba_calor_aqs', floors: ['2'], icon: 'i-heat', text: d => `<b>AQS</b><span>${d.tempC == null ? '—' : `${d.tempC.toFixed(1).replace('.', ',')} °C`}</span>` },
  { id: 'sala', key: 'cortina_sala', floors: ['all', '2'], icon: 'i-sofa', text: () => `<b>Sala</b><span>${state.climate.indoorTemp == null ? '—' : `${state.climate.indoorTemp.toFixed(1)}°`}</span>` },
  { id: 'suite', key: 'cortina_suite', floors: ['3'], icon: 'i-curtain', text: d => `<b>Suíte</b><span>${d.offline ? 'cortina offline' : d.state ? 'cortina aberta' : 'cortina fechada'}</span>` }
];
const labelLayer = document.getElementById('labels');
// linhas que ligam cada etiqueta ao objeto (desenhadas por baixo das etiquetas)
const SVGNS = 'http://www.w3.org/2000/svg';
const linkSvg = document.createElementNS(SVGNS, 'svg');
linkSvg.setAttribute('class', 'label-links');
labelLayer.prepend(linkSvg);
function labelLink(L) {
  if (!L.line) {
    L.line = document.createElementNS(SVGNS, 'line');
    L.dot = document.createElementNS(SVGNS, 'circle');
    L.dot.setAttribute('r', '3');
    linkSvg.append(L.line, L.dot);
  }
  return L;
}
function mkLabelEl(L) {
  const el = document.createElement('button');
  el.className = 'tag';
  el.innerHTML = `<span class="tag-ic"><svg><use href="#${L.icon}"/></svg></span><span class="tag-text"></span>`;
  el.onclick = () => { if (L.key) { focusDevice(L.key); if (hasSheet(state.devices[L.key])) openSheet(L.key); } else selectFloor('all'); };
  labelLayer.appendChild(el);
  L.el = el;
  L.textEl = el.querySelector('.tag-text');
}
LABELS.forEach(mkLabelEl);
function updateLabelContent() {
  LABELS.forEach(L => {
    if (L.pet) { L.textEl.innerHTML = L.text(); return; }
    const d = L.key ? state.devices[L.key] : null;
    L.missing = !!L.key && !d;                       // dispositivo que o tablet não tem (planeado/filtrado)
    if (L.missing) { L.el.style.display = 'none'; return; }
    if (!d.link && !DEMO) {                          // sem ligação: não inventa o estado
      L.textEl.innerHTML = L.text(d).replace(/<span>.*<\/span>/, '<span>sem ligação</span>');
      L.el.classList.remove('on');
      return;
    }
    L.textEl.innerHTML = L.text(d);
    L.empty = /<span>\s*[—-]?\s*<\/span>\s*$/.test(L.textEl.innerHTML);   // 'Sala —': sem valor, não se mostra
    L.el.classList.toggle('on', L.on ? !!L.on(d) : !!d.state && !d.offline);
  });
}
// ---------------------------------------------------------------------------
// Posição dos aparelhos no 3D (como o mapa da SmartThings): cada aparelho pode ter um pino
// (piso + x/y/z); a câmara, as etiquetas e a ficha usam-no em vez da peça desenhada
// ---------------------------------------------------------------------------
const pinObjs = new Map();                          // key -> Mesh invisível presa ao grupo do piso (etiqueta e câmara)

// põe a peça num piso/posição/rotação (graus). Devolve false se a peça não se mexe (cobertura)
function placePiece(key, at) {
  const o = sceneObjects[key];
  const fg = at && floorGroups[Number(at.floor)];
  if (!o?.root || !fg) return false;
  const sig = `${at.floor}|${at.x}|${at.y}|${at.z}|${at.ry || 0}`;
  if (o.sig === sig) return false;
  o.sig = sig;
  if (o.root.parent !== fg) {
    fg.add(o.root);
    o.root.traverse(n => { n.userData.floor = Number(at.floor); });   // floorOf() guarda o piso em cache
  }
  o.root.position.set(at.x, at.y, at.z);
  o.root.rotation.y = THREE.MathUtils.degToRad(at.ry || 0);
  return true;
}
// aparelho sem peça desenhada (tomadas, importados): cria-a pelo tipo
function ensurePiece(key, d) {
  let o = sceneObjects[key];
  if (o && !o.pinOnly) return o;
  o = sceneObjects[key] = makePiece(key, d.type);
  prepareSolids(o.root);
  return o;
}
function removePiece(key) {
  const o = sceneObjects[key];
  o.root.removeFromParent();
  const i = interactiveMeshes.indexOf(o.mesh);
  if (i >= 0) interactiveMeshes.splice(i, 1);
  delete sceneObjects[key];
}

function applyPins() {
  const all = state.allDevices || state.devices;
  const held = pinEditor?.activeKey();              // a peça que está a ser arrastada não volta atrás
  let moved = false;
  pinObjs.forEach((m, k) => {
    if (all[k]?.pin) return;
    m.removeFromParent(); pinObjs.delete(k);
    if (sceneObjects[k]) delete sceneObjects[k].pin;
  });
  Object.entries(sceneObjects).forEach(([k, o]) => {      // sem pino: a peça volta ao sítio de origem
    if (k === held || all[k]?.pin || !o.root) return;
    if (o.made) { removePiece(k); moved = true; }
    else moved = placePiece(k, o.home) || moved;
  });
  Object.entries(all).forEach(([k, d]) => {
    const p = d.pin; const fg = p && floorGroups[Number(p.floor)];
    if (!fg) return;
    const o = ensurePiece(k, d);
    if (k !== held) moved = placePiece(k, p) || moved;
    let m = pinObjs.get(k);
    if (!m) { m = new THREE.Mesh(new THREE.SphereGeometry(0.02), new THREE.MeshStandardMaterial({ visible: false })); m.userData.pin = k; pinObjs.set(k, m); }
    if (m.parent !== fg) fg.add(m);
    m.position.set(p.x, p.y, p.z);
    o.pin = m;
  });
  // a fita LED vai presa às costas da TV da suíte, mesmo que a TV tenha sido mudada no editor
  const tv = all.tv_suite?.pin;
  if (tv) {
    const a = THREE.MathUtils.degToRad(tv.ry || 0);
    moved = placePiece('led_painel_tv', { ...tv, x: tv.x + 0.02 * Math.cos(a), z: tv.z - 0.02 * Math.sin(a) }) || moved;
  }
  if (moved) invalidateShadows();
  // etiqueta própria para cada aparelho que tem sítio no 3D (peça desenhada ou pino) e ainda não tem uma
  Object.entries(state.devices).forEach(([k, d]) => {
    if (!sceneObjects[k] || !['1', '2', '3'].includes(String(d.pin?.floor ?? d.floor))) return;
    let L = LABELS.find(x => x.key === k);
    if (!L) {
      L = { id: `pin_${k}`, key: k, dyn: true, floors: [], icon: deviceIcon(k, d), dy: 0.45, text: x => `<b>${esc(x.short || x.name)}</b><span>${esc(deviceMeta(x))}</span>` };
      LABELS.push(L); mkLabelEl(L);
    }
    if (L.dyn) L.floors = [String(d.pin?.floor ?? d.floor)];
  });
  for (let i = LABELS.length - 1; i >= 0; i--) {     // aparelho que saiu do tablet: sai a etiqueta própria
    const L = LABELS[i];
    if (L.dyn && !(state.devices[L.key] && sceneObjects[L.key])) { L.el.remove(); L.line?.remove(); L.dot?.remove(); LABELS.splice(i, 1); }
  }
}
var pinEditor = null;                               // arrastar marcadores (js/pin-editor.js), só com ?posicionar
let pinEditorLoading = false;
function pinEditUI() {
  if (!EDIT_PINS) return;
  if (pinEditor) return pinEditor.refresh();
  if (pinEditorLoading || !(state.allDevices || Object.keys(state.devices).length)) return;
  pinEditorLoading = true;
  import('./pin-editor.js').then(m => {
    pinEditor = m.startPinEditor({
      THREE, camera, renderer, controls, floorGroups, sceneObjects, esc, selectFloor, flyTo, views: VIEWS,
      requestRender, icon: deviceIcon, getState: () => state, getFloor: () => activeFloor, refresh: () => updateAll(), pieceHeight,
      preview: (key, at) => {                       // a peça acompanha o arrasto
        ensurePiece(key, (state.allDevices || state.devices)[key]);
        if (placePiece(key, at)) { invalidateShadows(); requestRender(); }
      }
    });
    updateAll();
  }).catch(err => { console.error(err); toast('Não foi possível abrir o editor', 'i-wifi', true); });
}
const _lv = new THREE.Vector3();
const _lv2 = new THREE.Vector3();
function updateLabelPositions() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  sheetAnchor = null;
  LABELS.forEach(L => {
    let visible = L.floors.includes(activeFloor) && !L.missing && !L.empty && !(PHONE && L.pet);
    if (visible) {
      if (L.key) {
        const obj = sceneObjects[L.key];
        if (!obj) { visible = false; } else { (obj.pin || obj.mesh).getWorldPosition(_lv); _lv.y += L.pointDy ?? 0; }   // pointDy: dorso dos animais
      } else {
        _lv.copy(L.point());
      }
    }
    let ax = 0;
    let ay = 0;
    if (visible) {
      // ponto do objeto (onde a linha termina) e ponto da etiqueta (um pouco acima)
      _lv2.copy(_lv).project(camera);
      ax = (_lv2.x * 0.5 + 0.5) * w;
      ay = (-_lv2.y * 0.5 + 0.5) * h;
      _lv.y += L.dy ?? 0.9;
      _lv.project(camera);
      visible = _lv.z < 1 && _lv2.z < 1 && Math.abs(_lv.x) < 1.05 && Math.abs(_lv.y) < 1.05;
    }
    labelLink(L);
    if (sheetKey && L.key === sheetKey) {           // a etiqueta deste aparelho passou a ser a ficha
      if (visible) sheetAnchor = { x: ax, y: ay };
      visible = false;
    }
    if (!visible) { L.el.style.display = 'none'; L.box = null; L.line.style.display = 'none'; L.dot.style.display = 'none'; return; }
    L.el.style.display = '';
    const lw = L.el.offsetWidth;
    L.w0 = lw;
    L.anchor = { x: ax, y: ay };
    L.box = { x: (_lv.x * 0.5 + 0.5) * w - lw / 2, y: Math.min((-_lv.y * 0.5 + 0.5) * h - 36, ay - 52), w: lw, h: 36 };
  });
  // evita sobreposição: de cima para baixo, empurra a etiqueta para baixo/lado se colidir
  const placed = [];
  LABELS.filter(L => L.box).sort((a, b) => a.box.y - b.box.y).forEach(L => {
    const b = L.box;
    for (let guard = 0; guard < 6; guard++) {
      const hit = placed.find(p => b.x < p.x + p.w + 6 && b.x + b.w + 6 > p.x && b.y < p.y + p.h + 6 && b.y + b.h + 6 > p.y);
      if (!hit) break;
      b.y = hit.y + hit.h + 8;
    }
    b.x = THREE.MathUtils.clamp(b.x, freeRect.l + 6, freeRect.r - b.w - 6);   // dentro da área livre
    b.y = Math.max(b.y, freeRect.t + 6);
    placed.push(b);
    L.el.style.transform = `translate(${Math.round(b.x)}px, ${Math.round(b.y)}px)`;
    // linha: do bordo da etiqueta mais próximo do objeto até ao objeto
    const a = L.anchor;
    const fromY = a.y >= b.y + b.h ? b.y + b.h : a.y <= b.y ? b.y : b.y + b.h / 2;
    const fromX = THREE.MathUtils.clamp(a.x, b.x + 14, b.x + b.w - 14);
    L.line.setAttribute('x1', fromX.toFixed(1));
    L.line.setAttribute('y1', fromY.toFixed(1));
    L.line.setAttribute('x2', a.x.toFixed(1));
    L.line.setAttribute('y2', a.y.toFixed(1));
    L.dot.setAttribute('cx', a.x.toFixed(1));
    L.dot.setAttribute('cy', a.y.toFixed(1));
    const hidden = L.w0 === 0;                    // etiqueta escondida por CSS (sem getComputedStyle a cada frame)
    L.line.style.display = hidden ? 'none' : '';
    L.dot.style.display = hidden ? 'none' : '';
  });
  placeSheet();
}

// Raycaster sem disparos acidentais durante rotação da câmara
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downPos = { x: 0, y: 0 };

window.addEventListener('pointerdown', (e) => {
  if (e.isPrimary) downPos = { x: e.clientX, y: e.clientY };
});

window.addEventListener('pointerup', (e) => {
  if (!e.isPrimary) return;
  if (e.target !== renderer.domElement) return;   // só toques no 3D (nunca através de painéis/etiquetas)
  if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
  // toque simples para acordar: a câmara volta à vista (o OrbitControls cancelou o voo no pointerdown)
  if (wakeTap) { flyTo(VIEWS[activeFloor].pos, VIEWS[activeFloor].target, false, WAKE_FLY_MS); return; }
  if (floorAnim) return;   // a meio da transição há pisos meio apagados ou cortados: não ligar o que não se vê
  if (EDIT_PINS) return;   // no editor de posições um toque no 3D não comanda aparelhos

  pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);

  // só os dispositivos do piso escolhido: a base esbatida por baixo vê-se através do chão (o raio
  // não testa lajes nem paredes) e um toque no piso de cima ligaria uma luz do de baixo
  const onView = m => activeFloor === 'all' || [0, Number(activeFloor)].includes(floorOf(m));
  const visible = interactiveMeshes.filter(m => m.visible && m.parent && m.parent.visible && onView(m));
  const hits = raycaster.intersectObjects(visible);
  if (!(hits.length > 0 && hits[0].object.userData.key)) closeSheet();   // toque no vazio fecha a ficha
  if (hits.length > 0 && hits[0].object.userData.key) {
    const key = hits[0].object.userData.key;
    const d = state.devices[key];
    if (d?.hold && canControl(d)) {               // porta e portão: só com toque longo (acesso rápido ou painel)
      toast(`${QUICK_NAME[d.type] ?? d.name}: mantenha premido no painel para ${QUICK_VERB[d.type]?.(d) ?? 'confirmar'}`, 'i-hand');
      focusDevice(key);
    } else {
      // rodar ou limpar o ecrã não pode ligar nada: o 3D mostra, o comando fica na ficha ou no cartão
      swallowClick = true;                        // a ficha pode abrir debaixo do dedo: o click não a atinge
      focusDevice(key);
      if (hasSheet(d)) openSheet(key);
      else if (canControl(d)) toast(`${d.name}: comanda no painel`, 'i-hand');
    }
  }
});

let lastMotion = 0;
let lastFrameT = performance.now();
let ambientSway = null;
const _swayV = new THREE.Vector3();
const IDLE_FRAME_MS = 1000 / 30 - 4;   // folga de 4 ms para a variação do requestAnimationFrame
let lastIdleDraw = 0;
let lastAnim = -1e9;   // último frame com animação contínua (só conta no perfil leve)
function animate() {
  requestAnimationFrame(animate);
  // tempo real entre frames: as animações têm a mesma velocidade a 30 ou a 60 fps
  const tNow = performance.now();
  const dt = Math.min(0.1, (tNow - lastFrameT) / 1000);
  lastFrameT = tNow;

  let moving = false;
  Object.entries(state.devices).forEach(([k, dev]) => {
    const obj = sceneObjects[k];
    if (dev.type !== 'blind' || !obj || !obj.parts) return;
    const target = dev.state ? 0.12 : 1.0;
    obj.parts.forEach(part => {
      const m = part.mesh;
      const d = target - m.scale.y;
      if (Math.abs(d) < 0.001) return;
      m.scale.y = Math.abs(d) < 0.004 ? target : THREE.MathUtils.damp(m.scale.y, target, 7.5, dt);
      m.position.y = (part.baseY + part.baseH / 2) - (part.baseH * m.scale.y) / 2;
      moving = true;
    });
  });
  if (moving) invalidateShadows();

  if (floorAnim) { stepFloorAnim(); requestRender(); moving = true; }
  if (fly) { stepFly(); requestRender(); }
  const petsActive = typeof updatePets === 'function' && updatePets(dt, tNow);
  const wxActive = typeof updateWeatherFx === 'function' && updateWeatherFx(dt, tNow);
  const devActive = typeof updateDeviceFx === 'function' && updateDeviceFx(dt);
  if (devActive) requestRender();
  if (wxActive) requestRender();
  if (petsActive) requestRender();
  // Modo ambiente: a câmara balança devagar à volta da casa (±18° em ~70 s, leve aproximação)
  if (ambient && !fly && !floorAnim && !controlsActive) {
    if (!ambientSway) {
      ambientSway = { t0: tNow, sph: new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target)) };
    }
    const t = (tNow - ambientSway.t0) / 1000;
    const amp = nightFactor > 0.6 ? 0.18 : 0.32;
    const sw = ambientSway.sph.clone();
    sw.theta += Math.sin(t * Math.PI * 2 / 70) * amp;
    sw.phi += Math.sin(t * Math.PI * 2 / 95) * 0.035;
    sw.radius *= 1 + Math.sin(t * Math.PI * 2 / 120) * 0.025;
    camera.position.copy(controls.target).add(_swayV.setFromSpherical(sw));
    camera.lookAt(controls.target);
    requestRender();
  }
  const damping = controls.update();
  if (damping) requestRender();
  if (flashHelper) flashHelper.update();

  // Resolução adaptativa
  const now = performance.now();
  if (moving || fly || controlsActive || damping) lastMotion = now;
  // no tablet a resolução alta só volta após uma pausa: trocar realoca o buffer e, entre toques
  // seguidos, dava engasgos
  const wantDPR = now - lastMotion < (LOW ? 1500 : 180) ? DPR_MOVE : DPR_FULL;
  // no perfil leve (tablet) a AO é só para a imagem parada: com chuva, animais ou modo ambiente
  // cada frame pagaria o composer inteiro e o tablet caía para ~10 fps
  if (LOW && (petsActive || wxActive || devActive || ambient)) lastAnim = now;
  const aoRest = now - Math.max(lastMotion, lastAnim) > 180;
  // a oclusão ambiente entra em ~1/4 s quando tudo pára, em vez de aparecer de golpe
  if (gtaoPass) {
    const kAO = LOW ? (aoRest ? 1 : 0) : THREE.MathUtils.clamp((now - lastMotion - 180) / 260, 0, 1);
    const want = AO_STRENGTH * EASE.fade(kAO);
    if (want !== gtaoPass.blendIntensity) { gtaoPass.blendIntensity = want; requestRender(1); }
  }
  if (wantDPR !== currentDPR) {
    currentDPR = wantDPR;
    renderer.setPixelRatio(currentDPR);
    lastIdleDraw = 0;   // o canvas ficou vazio: desenha já, sem esperar pelo limite de 30 fps
    requestRender(1);
  }

  // Sem ninguém a tocar (animais, chuva, modo ambiente) chegam 30 fps. Limita-se por tempo e não por
  // contagem de frames, para dar o mesmo ritmo num ecrã de 60 Hz ou de 90 Hz (Tab A11+)
  const idleAnim = !EDIT_PINS && !fly && !floorAnim &&
    (ambient || ((petsActive || wxActive) && !devActive && !controlsActive && !damping && !moving));
  if (idleAnim) {
    if (tNow - lastIdleDraw < IDLE_FRAME_MS) return;
    lastIdleDraw = tNow;
  }

  if (renderFrames > 0) {
    if (shadowsDirty) {
      renderer.shadowMap.needsUpdate = true;
      shadowsDirty = false;
    }
    const sy = shakes.length ? shakeY() : 0;   // tremor do "clack": só no desenho, os controlos não o veem
    camera.position.y += sy;
    if (composer && currentDPR === DPR_FULL && aoRest) composer.render();
    else renderer.render(scene, camera);
    camera.position.y -= sy;
    if (sy) camera.updateMatrixWorld();          // as etiquetas projetam-se com a câmara sem tremor
    updateLabelPositions();
    pinEditor?.position();
    if (statsEl) updateStats();
    renderFrames--;
    if (!window.__firstFrameMs) window.__firstFrameMs = performance.now();
  }
}

// ---------------------------------------------------------------------------
// Auréolas de luz (bloom falso): sprites aditivos, praticamente grátis na GPU
// ---------------------------------------------------------------------------
const glowTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.10)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
Object.entries(sceneObjects).forEach(([k, o]) => {
  if (!o.light || k === 'led_painel_tv') return;     // fita atrás da TV: a auréola passava por cima da parede
  const sz = new THREE.Box3().setFromObject(o.mesh).getSize(new THREE.Vector3());
  const span = Math.max(sz.x, sz.y, sz.z);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTex,
    color: o.light.color,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  }));
  sprite.position.copy(o.mesh.position);
  sprite.scale.set(span * 1.15 + 0.7, Math.min(span * 1.15 + 0.7, sz.y * 1.4 + 0.9), 1);
  sprite.renderOrder = 10;
  o.mesh.parent.add(sprite);
  o.glow = sprite;
});

// ---------------------------------------------------------------------------
// Oclusão ambiente (GTAO) só em repouso: em movimento o render é simples e rápido; quando a câmara
// pára, desenha-se em alta qualidade (AO + resolução total). No perfil leve é UM frame; no normal
// a AO entra em ~1/4 s (cerca de 15 frames) para não aparecer de golpe.
// ---------------------------------------------------------------------------
const AO_ENABLED = qs.get('ao') !== '0' && !PHONE;          // sem oclusão ambiente no telemóvel (poupa bateria)
let composer = null;
let gtaoPass = null;
const AO_STRENGTH = 0.9;
if (AO_ENABLED) {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: LOW ? 2 : 4 });
  composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(DPR_FULL);
  composer.setSize(window.innerWidth, window.innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  gtaoPass = new GTAOPass(scene, camera, window.innerWidth, window.innerHeight);
  gtaoPass.output = GTAOPass.OUTPUT.Default;
  gtaoPass.blendIntensity = 0;
  gtaoPass.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: LOW ? 8 : 16 });
  gtaoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: LOW ? 8 : 16 });
  // vidro, empena fantasma, cortinados e auréolas não contam para a oclusão
  const baseOverride = gtaoPass.overrideVisibility.bind(gtaoPass);
  gtaoPass.overrideVisibility = function () {
    baseOverride();
    scene.traverse(o => {
      if (o.isSprite || o.userData.prepass) o.visible = false;
      else if (o.material && !Array.isArray(o.material) && o.material.transparent && !o.material.userData.solid) o.visible = false;
    });
  };
  composer.addPass(gtaoPass);
  composer.addPass(new OutputPass());
}

// ---------------------------------------------------------------------------
// Luz conforme a hora do dia (dia: sol e sombras; noite: cena escura, luzes em destaque)
// ---------------------------------------------------------------------------
var nightFactor = 0;
function applyTimeOfDay(hour) {
  const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);
  const day = smooth(6.5, 9, hour) * (1 - smooth(18.5, 21, hour));   // 0 noite … 1 dia
  nightFactor = 1 - day;
  surroundings.setNight(nightFactor);
  const golden = Math.max(0, 1 - Math.abs(hour - 19) / 2) * day;      // fim de tarde quente
  sunLight.intensity = 2.1 * day;
  sunLight.color.setHSL(0.09, 0.5 + 0.4 * golden, 0.93 - 0.12 * golden);
  // o sol varre um pouco ao longo do dia (sempre do lado visível da câmara)
  const az = THREE.MathUtils.degToRad(35 + (hour - 13) * 4);
  sunLight.position.set(18 * Math.cos(az), 12 + 10 * day, 18 * Math.sin(az));
  hemiLight.intensity = 0.65 * (0.35 + 0.65 * day);
  hemiLight.color.setHSL(0.08, 0.25, 0.55 + 0.4 * day);
  scene.environmentIntensity = 0.55 * (0.35 + 0.65 * day);
  renderer.toneMappingExposure = 1.05 * (0.82 + 0.18 * day);
  document.body.classList.toggle('night', nightFactor > 0.6);
  if (wxFx) dimForWeather(wxFx);
  invalidateShadows();
  updateAll();
}

// Ecrã inteiro ao primeiro toque (para browsers sem modo quiosque)
// O Chrome (Android) só aceita o pedido num gesto que "ativa" a página: levantar o dedo (pointerup)
// ou clique — o pointerdown de um toque NÃO serve. Tenta em cada toque até conseguir e volta a
// entrar se o sistema o tirar de ecrã inteiro. ?fullscreen=1 força também fora de ecrãs táteis.
// no telemóvel não: o ecrã inteiro escondia as horas e a bateria
const wantFullscreen = (qs.get('fullscreen') === '1' || (isTouch && !PHONE)) && qs.get('fullscreen') !== '0';
function enterFullscreen() {
  const el = document.documentElement;
  if (document.fullscreenElement || document.webkitFullscreenElement) return;
  const req = el.requestFullscreen?.bind(el) || el.webkitRequestFullscreen?.bind(el);
  if (!req) return;
  try {
    const r = req({ navigationUI: 'hide' });
    if (r && r.catch) r.catch(() => {});
  } catch { /* sem suporte: ignora */ }
}
if (wantFullscreen) {
  // capture: corre antes de qualquer outro handler que pare a propagação (ex.: sair do modo ambiente)
  window.addEventListener('pointerup', enterFullscreen, { capture: true });
  window.addEventListener('click', enterFullscreen, { capture: true });
}

// Contador de desempenho para testar no tablet: ?stats=1
const statsEl = qs.get('stats') ? Object.assign(document.createElement('div'), { className: 'perf-hud' }) : null;
if (statsEl) document.body.appendChild(statsEl);
let fpsFrames = 0;
let fpsT0 = performance.now();
let lastRenderT = 0;
const hudInfo = () => `${window.innerWidth}×${window.innerHeight} @${window.devicePixelRatio} · render DPR ${currentDPR} · ${LOW ? 'leve' : 'alto'}`;
function updateStats() {
  fpsFrames++;
  const t = performance.now();
  lastRenderT = t;
  if (t - fpsT0 >= 500) {
    const fps = Math.round(fpsFrames * 1000 / (t - fpsT0));
    statsEl.textContent = `${fps} fps · ${renderer.info.render.calls} draw · ${hudInfo()}`;
    fpsFrames = 0;
    fpsT0 = t;
  }
}
// sem render há algum tempo = repouso (render a pedido), não "fps baixo"
if (statsEl) setInterval(() => {
  if (performance.now() - lastRenderT > 700) {
    statsEl.textContent = `em repouso · ${hudInfo()}`;
    fpsFrames = 0;
    fpsT0 = performance.now();
  }
}, 700);

// ---------------------------------------------------------------------------
// Modo ambiente (proteção de ecrã do tablet de parede): após X min sem toques a interface
// recolhe-se, fica o relógio grande e a casa roda devagar (30 fps, resolução leve).
// À noite fica parada e escurecida — custo praticamente zero. Um toque volta ao normal.
// ---------------------------------------------------------------------------
const IDLE_MS = (Number(qs.get('idle')) || 180) * 1000;
const ambientEl = document.createElement('div');
ambientEl.id = 'ambient';
ambientEl.innerHTML = `
  <div class="amb-clock">
    <div class="amb-time" id="amb-time">--:--</div>
    <div class="amb-date" id="amb-date"></div>
    <div class="amb-info" id="amb-info"></div>
    <div class="amb-hint">Toque para voltar</div>
  </div>
  <div class="amb-widgets">
    <section class="glass widget w-weather" id="w-weather" hidden>
      <div class="w-head"><span>Meteorologia</span><span class="muted" id="w-wx-local">Porto · IPMA</span></div>
      <div class="w-wx-now">
        <svg class="w-wx-ic"><use id="w-wx-ic" href="#i-sun"/></svg>
        <div><div class="w-big" id="w-wx-max">--°</div><div class="muted" id="w-wx-desc"></div></div>
      </div>
      <div class="w-wx-days" id="w-wx-days"></div>
    </section>
    <section class="glass widget w-energy">
      <div class="w-head"><span>Energia agora</span><span class="muted">hoje <b id="w-en-kwh">--</b> kWh</span></div>
      <div class="w-en-row">
        <div><span class="w-dot sun"></span>Solar<div class="w-big" id="w-en-solar">--</div></div>
        <div><span class="w-dot home"></span>Casa<div class="w-big" id="w-en-load">--</div></div>
      </div>
      <div class="w-bar"><span id="w-en-bar"></span></div>
      <div class="muted w-small" id="w-en-note"></div>
    </section>
    <section class="glass widget w-home">
      <div class="w-head"><span>Casa</span><span class="muted" id="w-home-temp"></span></div>
      <div class="w-home-grid">
        <div><svg><use href="#i-lock"/></svg><b id="w-h-door">—</b><span>porta</span></div>
        <div><svg><use href="#i-car"/></svg><b id="w-h-gate">—</b><span>portão</span></div>
        <div><svg><use href="#i-plug"/></svg><b id="w-h-ev">—</b><span>Wallbox</span></div>
        <div><svg><use href="#i-heat"/></svg><b id="w-h-aqs">—</b><span>água quente</span></div>
      </div>
    </section>
  </div>`;
document.body.appendChild(ambientEl);
let ambient = false;
let swallowPointerUp = false;
var wakeTap = false;       // o gesto em curso foi o que acordou o modo ambiente
var swallowClick = false;  // o click deste gesto não pode carregar em nada
let idleTimer = null;

// ---------------------------------------------------------------------------
// Meteorologia (servidor local → IPMA). ?wxdemo=1 usa dados de demonstração para pré-visualizar.
// ---------------------------------------------------------------------------
const WX = {
  sun: { ic: 'i-sun', txt: 'Céu limpo' },
  partly: { ic: 'i-partly', txt: 'Pouco nublado' },
  cloud: { ic: 'i-cloud', txt: 'Nublado' },
  rain: { ic: 'i-rain', txt: 'Chuva' },
  fog: { ic: 'i-fog', txt: 'Nevoeiro' },
  snow: { ic: 'i-snowflake', txt: 'Neve' },
  storm: { ic: 'i-storm', txt: 'Trovoada' }
};
function wxKind(t) {
  if (t === 1) return 'sun';
  if ([2, 3, 25].includes(t)) return 'partly';
  if ([4, 5, 24, 27].includes(t)) return 'cloud';
  if (t >= 6 && t <= 15) return 'rain';
  if ([16, 17, 26].includes(t)) return 'fog';
  if ([18, 22, 28, 29, 30].includes(t)) return 'snow';
  if ([19, 20, 21, 23].includes(t)) return 'storm';
  return 'cloud';
}
let weather = null;
async function loadWeather() {
  if (qs.get('wxdemo')) {
    const d = new Date();
    const iso = k => new Date(d.getTime() + k * 864e5).toISOString().slice(0, 10);
    weather = { local: 'Porto (demo)', days: [
      { date: iso(0), tMin: 9, tMax: 16, type: 3, rain: 10 }, { date: iso(1), tMin: 10, tMax: 15, type: 9, rain: 80 },
      { date: iso(2), tMin: 8, tMax: 14, type: 4, rain: 30 }, { date: iso(3), tMin: 7, tMax: 17, type: 1, rain: 0 }] };
  } else {
    try {
      const r = await fetch('/api/weather');
      weather = r.ok ? await r.json() : null;
    } catch { weather = null; }
  }
  renderWeather();
  if (energySim) refreshEnergySim();
}
function renderWeather() {
  const ok = weather && weather.days && weather.days.length;
  document.getElementById('w-weather').hidden = !ok;
  document.getElementById('wx-pill').hidden = !ok;
  if (!ok) return;
  const t = weather.days[0];
  const k = WX[wxKind(t.type)];
  document.getElementById('wx-pill-ic').setAttribute('href', `#${k.ic}`);
  document.getElementById('wx-pill-text').textContent = `${Math.round(t.tMax)}° / ${Math.round(t.tMin)}°`;
  document.getElementById('w-wx-ic').setAttribute('href', `#${k.ic}`);
  document.getElementById('w-wx-max').textContent = `${Math.round(t.tMax)}°`;
  document.getElementById('w-wx-desc').textContent = `${k.txt} · mín ${Math.round(t.tMin)}° · chuva ${Math.round(t.rain)}%`;
  document.getElementById('w-wx-local').textContent = `${weather.local} · IPMA`;
  document.getElementById('w-wx-days').innerHTML = weather.days.slice(1, 4).map(d => {
    const kk = WX[wxKind(d.type)];
    const wd = new Date(`${d.date}T12:00:00`).toLocaleDateString('pt-PT', { weekday: 'short' }).replace('.', '');
    return `<div><span class="muted">${wd}</span><svg><use href="#${kk.ic}"/></svg><b>${Math.round(d.tMax)}°</b><span class="muted">${Math.round(d.tMin)}°</span></div>`;
  }).join('');
}
loadWeather();
setInterval(loadWeather, 30 * 60 * 1000);

function updateAmbientText() {
  const now = new Date();
  document.getElementById('amb-time').textContent = now.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
  document.getElementById('amb-date').textContent = now.toLocaleDateString('pt-PT', { weekday: 'long', day: 'numeric', month: 'long' });
  const c = state.climate;
  const climaTxt = c.indoorTemp == null ? '' : `${tempTxt(c.indoorTemp, '°')} interior${c.humidity == null ? '' : ` · ${c.humidity}% HR`}`;
  document.getElementById('amb-info').textContent = natalOn() ? [natalGreeting(), climaTxt].filter(Boolean).join(' · ') : climaTxt;
  // Widget energia
  const e = state.energy;
  const loadW = Object.values(state.devices).reduce((a, d) => a + (d.planned || d.offline ? 0 : d.powerW || 0), 0);
  const solarW = (e.solarKw ?? 0) * 1000;
  document.getElementById('w-en-kwh').textContent = e.todayKwh == null ? '—' : e.todayKwh.toFixed(1);
  const noSolar = false;
  document.getElementById('w-en-solar').textContent = `${(solarW / 1000).toFixed(2)} kW`;
  document.getElementById('w-en-load').textContent = loadW ? `${(loadW / 1000).toFixed(2)} kW` : '—';
  const cover = loadW > 0 ? Math.min(100, Math.round(solarW / loadW * 100)) : 0;
  document.getElementById('w-en-bar').style.width = `${cover}%`;
  document.getElementById('w-en-note').textContent = noSolar ? 'sem dados de energia' : solarW >= loadW ? `Solar cobre o consumo · excedente ${((solarW - loadW) / 1000).toFixed(2)} kW` : `Solar cobre ${cover}% do consumo`;
  // Widget casa
  const D = state.devices;
  const live = d => backendOnline && d && d.link && !d.offline;        // só mostra estados que vêm de uma ligação real
  document.getElementById('w-h-door').textContent = live(D.porta_entrada) ? (D.porta_entrada.state ? 'Trancada' : 'Destrancada') : '—';
  document.getElementById('w-h-gate').textContent = live(D.portao_garagem) ? (D.portao_garagem.state ? 'Aberto' : 'Fechado') : '—';
  document.getElementById('w-h-ev').textContent = live(D.wallbox_eqe) ? (D.wallbox_eqe.state ? kw(D.wallbox_eqe.powerW || 0) : 'Parado') : '—';
  document.getElementById('w-h-aqs').textContent = live(D.bomba_calor_aqs) && D.bomba_calor_aqs.tempC != null ? `${D.bomba_calor_aqs.tempC.toFixed(1).replace('.', ',')} °C` : '—';
  document.getElementById('w-home-temp').textContent = tempTxt(c.indoorTemp, '°');
  ['w-h-door', 'w-h-gate', 'w-h-ev', 'w-h-aqs'].forEach(id => { const el = document.getElementById(id); el.parentElement.hidden = el.textContent === '—'; });   // só o que existe
  const homeGrid = document.getElementById('w-h-door').closest('.w-home-grid');
  const homeCard = homeGrid?.closest('.widget, .w-card, .glass') ?? homeGrid;
  if (homeCard) homeCard.style.display = [...homeGrid.children].every(n => n.hidden) ? 'none' : '';
}
function enterAmbient() {
  if (ambient || PHONE || EDIT_PINS) return;        // sem modo ambiente no telemóvel nem no editor
  if (sending.size || sheetSending.size) return resetIdle();   // não tapar o ecrã com um comando a meio
  closeEnergy();
  closePets();
  if (sheetKey) closeSheet();
  if (!document.getElementById('settings-panel').hidden) toggleSettings(false);
  ambient = true;
  updateAmbientText();
  document.body.classList.add('ambient');
  const still = nightFactor > 0.6;
  document.body.classList.toggle('ambient-night', still);
  updateFraming();
  if (activeFloor !== 'all') selectFloor('all');
  else flyTo(VIEWS.all.pos, VIEWS.all.target);
  controls.autoRotate = false;          // em vez de rodar sempre: balanço lento e subtil (ver animate)
  ambientSway = null;
  startWeatherFx();
  requestRender();
}
function exitAmbient() {
  if (!ambient) return;
  ambient = false;
  controls.autoRotate = false;
  ambientSway = null;
  if (wxForced()) startWeatherFx(); else stopWeatherFx();
  document.body.classList.remove('ambient', 'ambient-night');
  updateFraming();
  flyTo(VIEWS[activeFloor].pos, VIEWS[activeFloor].target, false, WAKE_FLY_MS);
  requestRender();
}
function resetIdle() {
  clearTimeout(idleTimer);
  const ms = qs.get('idle') ? IDLE_MS : typeof settings !== 'undefined' ? settings.idleMin * 60000 : IDLE_MS;
  if (ms > 0) idleTimer = setTimeout(enterAmbient, ms);
}
// a app quiosque acorda o ecrã e avisa. Toque: sai do modo ambiente, para o toque seguinte já agir.
// Aproximação: mostra o modo ambiente; só um toque passa para o modo de controlo
window.addEventListener('domo-wake', () => { exitAmbient(); resetIdle(); });
window.addEventListener('domo-ambient', () => { clearTimeout(idleTimer); enterAmbient(); });
window.addEventListener('pointerdown', (e) => {
  if (e.isPrimary) { wakeTap = false; swallowClick = false; }
  if (ambient) {
    swallowClick = true;
    // no 3D o gesto segue para a câmara (arrastar responde logo); o toque não liga aparelhos (wakeTap).
    // Fora do 3D continua a ser engolido, para não carregar em nada que reapareça debaixo do dedo
    if (e.target === renderer.domElement) {
      wakeTap = true;
    } else {
      e.stopPropagation();
      e.preventDefault();
      swallowPointerUp = true;
    }
    exitAmbient();
  }
  resetIdle();
}, { capture: true });
// um arrasto longo não pode cair no modo ambiente com o dedo no ecrã
window.addEventListener('pointermove', (e) => { if (e.buttons) resetIdle(); }, { capture: true, passive: true });
window.addEventListener('pointerup', (e) => {
  resetIdle();
  if (swallowPointerUp) { e.stopPropagation(); swallowPointerUp = false; }
}, { capture: true });
window.addEventListener('click', (e) => {
  if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); }
}, { capture: true });
setInterval(() => { if (ambient) updateAmbientText(); }, 20000);
resetIdle();

// ---------------------------------------------------------------------------
// ENERGIA (simulada): perfil do dia + painel com fluxo, indicadores, gráfico e repartição
// ---------------------------------------------------------------------------
var energySim = null;
let energyRange = 'day';
const fmtKw = w => `${(w / 1000).toFixed(w >= 10000 ? 1 : 2).replace('.', ',')} kW`;
const fmtKwh = k => `${k.toFixed(k >= 100 ? 0 : 1).replace('.', ',')}`;
const fmtEur = v => `${v.toFixed(2).replace('.', ',')} €`;

function refreshEnergySim() {
  const now = new Date();
  if (qs.get('hour') !== null) {                     // ?hour=13 também move o "agora" da simulação
    const h = Number(qs.get('hour'));
    now.setHours(Math.floor(h), Math.round((h % 1) * 60), 0, 0);
  }
  const today = weather?.days?.[0];
  const sameDay = today && today.date === now.toISOString().slice(0, 10);
  const profile = simulateDay(now, { ipmaType: sameDay ? today.type : null });
  const snap = nowSnapshot(profile, now);
  energySim = { profile, snap, date: now };
  // alimenta o resto do dashboard (cartão "Energia Hoje", pastilha do topo, modo ambiente)
  const hourly = [];
  for (let h = 0; h < 24; h++) hourly.push(profile.load.slice(h * 4, h * 4 + 4).reduce((a, w) => a + w, 0) / 4000);
  energySim.hourly = hourly;
  reapplyEnergySim();
  updateAll();
  if (document.body.classList.contains('energy-open')) renderEnergyView();
}

// o estado vindo do servidor não traz a simulação: volta a aplicá-la
function reapplyEnergySim() {
  if (!energySim || !state.energy) return;
  state.energy.history = energySim.hourly;
  state.energy.todayKwh = energySim.snap.solarKwh;
  state.energy.simulated = true;
}

function soFar(profile, idx) {
  const k = arr => arr.slice(0, idx + 1).reduce((a, w) => a + w, 0) / 4000;
  const t = { solar: k(profile.solar), load: k(profile.load), base: k(profile.base), aqs: k(profile.aqs), ev: k(profile.ev), imp: k(profile.imp), exp: k(profile.exp) };
  t.self = t.solar - t.exp;
  t.selfPct = t.solar > 0 ? t.self / t.solar * 100 : 0;
  t.autoPct = t.load > 0 ? t.self / t.load * 100 : 0;
  t.saved = t.self * TARIFF_BUY + t.exp * 0.05;
  return t;
}

function renderFlow(snap) {
  const svg = document.getElementById('flow-svg');
  const N = {
    solar: { x: 260, y: 62, ic: 'i-sun', lbl: 'Solar', val: snap.solarW },
    grid: { x: 72, y: 176, ic: 'i-bolt', lbl: snap.expW > 20 ? 'Para a rede' : 'Da rede', val: snap.expW > 20 ? snap.expW : snap.impW },
    home: { x: 260, y: 176, ic: 'i-home', lbl: 'Casa', val: snap.baseW },
    ev: { x: 448, y: 116, ic: 'i-plug', lbl: 'Wallbox EQE', val: snap.evW },
    aqs: { x: 448, y: 236, ic: 'i-heat', lbl: 'Água quente', val: snap.aqsW }
  };
  const solarToHome = Math.min(snap.solarW, snap.loadW);
  const links = [
    { d: 'M260 94 L260 144', w: solarToHome, cls: 'solar' },
    { d: 'M232 76 C150 84 92 112 78 144', w: snap.expW, cls: 'export' },
    { d: 'M104 176 L228 176', w: snap.impW, cls: 'grid' },
    { d: 'M290 166 C350 148 380 120 416 116', w: snap.evW, cls: 'use' },
    { d: 'M290 186 C350 208 380 232 416 236', w: snap.aqsW, cls: 'use' }
  ];
  const width = w => 2 + Math.min(9, w / 800);
  const dur = w => Math.max(0.45, 2.2 - w / 3500).toFixed(2);
  svg.innerHTML = links.map(l => `
      <path class="fl-track" d="${l.d}" stroke-width="${width(l.w) + 2}"/>
      ${l.w > 20 ? `<path class="fl-run ${l.cls}" d="${l.d}" stroke-width="${width(l.w)}" style="animation-duration:${dur(l.w)}s"/>` : ''}`).join('') +
    Object.entries(N).map(([k, n]) => `
      <g class="node ${k} ${n.val > 20 ? 'on' : ''}" transform="translate(${n.x} ${n.y})">
        <circle r="30"/>
        <svg x="-13" y="-13" width="26" height="26"><use href="#${n.ic}"/></svg>
        <text class="n-val" y="${k === 'solar' ? -40 : 50}">${fmtKw(n.val)}</text>
        <text class="n-lbl" y="${k === 'solar' ? -55 : 64}">${n.lbl}</text>
      </g>`).join('');
  document.getElementById('ev-now-time').textContent = new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
}

function renderKpis(t) {
  const kpi = (lbl, val, unit, extra = '', cls = '') => `<div class="kpi ${cls}"><div class="k-lbl">${lbl}</div><div class="k-val">${val}<small>${unit}</small></div>${extra}</div>`;
  const bar = pct => `<div class="k-bar"><span style="width:${Math.min(100, pct).toFixed(0)}%"></span></div>`;
  document.getElementById('ev-kpis').innerHTML =
    kpi('Produção hoje', fmtKwh(t.solar), 'kWh') +
    kpi('Consumo hoje', fmtKwh(t.load), 'kWh') +
    kpi('Autossuficiência', t.autoPct.toFixed(0), '%', bar(t.autoPct)) +
    kpi('Autoconsumo', t.selfPct.toFixed(0), '%', bar(t.selfPct)) +
    kpi('Da rede', fmtKwh(t.imp), 'kWh') +
    kpi('Poupança hoje', t.saved.toFixed(2).replace('.', ','), '€', '', 'hi');
}

function renderChart() {
  const svg = document.getElementById('ev-chart');
  const W = 640, H = 220, pad = { l: 34, r: 8, t: 10, b: 22 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const titles = { day: 'Produção vs consumo · hoje', week: 'Últimos 7 dias', month: 'Últimos 30 dias' };
  document.getElementById('ev-chart-title').textContent = titles[energyRange];
  if (energyRange === 'day') {
    const P = energySim.profile;
    const max = Math.max(1000, ...P.solar, ...P.load) * 1.08;
    const X = i => pad.l + (i / (STEPS - 1)) * iw;
    const Y = w => pad.t + ih - (w / max) * ih;
    const line = arr => arr.map((w, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(w).toFixed(1)}`).join(' ');
    const band = (top, bot) => `M${top.map((w, i) => `${X(i).toFixed(1)} ${Y(w).toFixed(1)}`).join(' L')} L${bot.map((w, i) => `${X(i).toFixed(1)} ${Y(w).toFixed(1)}`).reverse().join(' L')} Z`;
    const impTop = P.load.map((l, i) => Math.max(l, P.solar[i]));
    const expTop = P.solar.map((sv, i) => Math.max(sv, P.load[i]));
    const idx = energySim.snap.idx;
    const kTicks = [0, max / 2, max].map(v => `<text x="${pad.l - 6}" y="${Y(v) + 3}" text-anchor="end">${(v / 1000).toFixed(1)}${v === max ? ' kW' : ''}</text><line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,0.07)"/>`).join('');
    const hTicks = [0, 6, 12, 18, 24].map(h => `<text x="${pad.l + (h / 24) * iw}" y="${H - 6}" text-anchor="middle">${String(h).padStart(2, '0')}h</text>`).join('');
    svg.innerHTML = `${kTicks}${hTicks}
      <path d="${band(impTop, P.solar)}" fill="rgba(241,169,120,0.32)"/>
      <path d="${band(expTop, P.load)}" fill="rgba(158,216,240,0.30)"/>
      <path d="${line(P.solar)} L${X(STEPS - 1)} ${Y(0)} L${X(0)} ${Y(0)} Z" fill="rgba(191,229,154,0.22)"/>
      <path d="${line(P.solar)}" fill="none" stroke="#bfe59a" stroke-width="2"/>
      <path d="${line(P.load)}" fill="none" stroke="#f1c87a" stroke-width="1.6"/>
      <line x1="${X(idx)}" x2="${X(idx)}" y1="${pad.t}" y2="${pad.t + ih}" stroke="rgba(255,255,255,0.5)" stroke-dasharray="3 3"/>
      <circle cx="${X(idx)}" cy="${Y(P.solar[idx])}" r="4" fill="#bfe59a"/>
      <circle cx="${X(idx)}" cy="${Y(P.load[idx])}" r="4" fill="#f1c87a"/>`;
  } else {
    const days = history(energyRange === 'week' ? 7 : 30);
    const max = Math.max(...days.map(d => Math.max(d.solar, d.load))) * 1.1;
    const n = days.length, slot = iw / n, bw = Math.max(3, slot * 0.36);
    const Y = v => pad.t + ih - (v / max) * ih;
    const lbl = d => energyRange === 'week' ? d.date.toLocaleDateString('pt-PT', { weekday: 'short' }).replace('.', '') : String(d.date.getDate());
    const kTicks = [0, max / 2, max].map(v => `<text x="${pad.l - 6}" y="${Y(v) + 3}" text-anchor="end">${v.toFixed(0)}${v === max ? ' kWh' : ''}</text><line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,0.07)"/>`).join('');
    svg.innerHTML = `${kTicks}` + days.map((d, i) => {
      const x = pad.l + i * slot + slot / 2;
      const showLbl = energyRange === 'week' || i % 3 === 0 || i === n - 1;
      return `<rect x="${(x - bw - 1).toFixed(1)}" y="${Y(d.solar).toFixed(1)}" width="${bw.toFixed(1)}" height="${(pad.t + ih - Y(d.solar)).toFixed(1)}" rx="2" fill="#bfe59a"/>
        <rect x="${(x + 1).toFixed(1)}" y="${Y(d.load).toFixed(1)}" width="${bw.toFixed(1)}" height="${(pad.t + ih - Y(d.load)).toFixed(1)}" rx="2" fill="#f1c87a" opacity="0.85"/>
        ${showLbl ? `<text x="${x.toFixed(1)}" y="${H - 6}" text-anchor="middle">${lbl(d)}</text>` : ''}`;
    }).join('');
  }
}

function renderSplit(t) {
  const parts = [
    { k: 'Casa (base)', v: t.base, c: '#f7f5f2' },
    { k: 'Wallbox EQE', v: t.ev, c: '#9ed8f0' },
    { k: 'Água quente (AQS)', v: t.aqs, c: '#f3a97a' }
  ];
  const tot = parts.reduce((a, p) => a + p.v, 0) || 1;
  let off = 0;
  document.getElementById('ev-donut').innerHTML = '<circle cx="60" cy="60" r="44" stroke="rgba(255,255,255,0.08)"/>' + parts.map(p => {
    const len = (p.v / tot) * 100;
    const c = `<circle cx="60" cy="60" r="44" stroke="${p.c}" pathLength="100" stroke-dasharray="${Math.max(0, len - 1).toFixed(2)} 100" stroke-dashoffset="${(-off).toFixed(2)}"/>`;
    off += len;
    return c;
  }).join('');
  document.getElementById('ev-split').innerHTML = parts.map(p => `<div><span class="sw" style="background:${p.c}"></span>${p.k}<b>${fmtKwh(p.v)} kWh</b></div>`).join('') +
    `<div class="muted" style="font-size:0.7rem">Custo da rede hoje <b>${fmtEur(t.imp * TARIFF_BUY)}</b></div>`;
}

function renderTip(snap, t) {
  let ic = 'i-leaf', warn = false, title, text;
  if (snap.expW > 1500 && snap.evW === 0) {
    title = `Excedente de ${fmtKw(snap.expW)}`;
    text = 'Bom momento para carregar o EQE ou aquecer a água com energia solar.';
  } else if (snap.evW > 0 && snap.impW > 2000) {
    ic = 'i-plug'; warn = true;
    title = 'A Wallbox está a puxar da rede';
    text = `${fmtKw(snap.impW)} da rede agora. Carregar ao meio-dia aproveitaria o solar.`;
  } else if (snap.solarW < 20) {
    ic = 'i-moon';
    title = 'Sem produção solar';
    text = `Hoje o solar cobriu ${t.autoPct.toFixed(0)}% do consumo e poupou ${fmtEur(t.saved)}.`;
  } else {
    title = `Solar a cobrir ${Math.min(100, (snap.solarW / Math.max(1, snap.loadW)) * 100).toFixed(0)}% do consumo`;
    text = `Autoconsumo hoje ${t.selfPct.toFixed(0)}% · poupança ${fmtEur(t.saved)}.`;
  }
  document.getElementById('ev-tip').innerHTML = `<span class="tip-ic ${warn ? 'warn' : ''}"><svg><use href="#${ic}"/></svg></span><div><b>${title}</b><p>${text}</p></div>`;
}

function renderEnergyView() {
  document.getElementById('energy-view').classList.toggle('no-data', !energySim);
  document.getElementById('ev-sim-chip').hidden = !energySim;
  if (!energySim) return renderCost();
  const t = soFar(energySim.profile, energySim.snap.idx);
  renderFlow(energySim.snap);
  renderKpis(t);
  renderChart();
  renderSplit(t);
  renderTip(energySim.snap, t);
}
const fmtKwh2 = k => k.toFixed(k < 10 ? 2 : 1).replace('.', ',');
const fmtPrice = v => `${v.toFixed(3).replace('.', ',')} €/kWh`;
// Custos do que é medido (ver lib/energylog.js). Não é a fatura: faltam os aparelhos que não medem.
function renderCost() {
  const c = state.cost, el = document.getElementById('ev-real');
  if (!c) { el.innerHTML = '<p class="glass card">Sem dados do servidor.</p>'; return; }
  const day = d => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const max = Math.max(0.01, ...c.days.map(d => d.eur));
  const bars = c.days.map(d => `<div class="cost-day" title="${day(d.day)}: ${fmtEur(d.eur)}">
      <span class="cost-val">${d.eur >= 0.005 ? d.eur.toFixed(2).replace('.', ',') : ''}</span>
      <span class="cost-bar"><i class="fora" style="height:${(d.eur - d.eurVazio) / max * 100}%"></i><i class="vazio" style="height:${d.eurVazio / max * 100}%"></i></span>
      <span class="cost-lbl">${d.day.slice(8, 10)}</span></div>`).join('');
  const rows = Object.entries(c.month.devices).sort((a, b) => b[1].eur - a[1].eur).map(([k, m]) => {
    const t = c.today.devices[k];
    return `<tr><td>${esc(c.names[k])}</td><td>${t ? fmtEur(t.eur) : '—'}</td><td>${fmtKwh2(m.kwh)} kWh</td><td><b>${fmtEur(m.eur)}</b></td></tr>`;
  }).join('');
  const e = c.estimate;
  const estimate = !e ? '' : `<article class="glass card cost-est">
      <div class="ev-card-head"><span>Casa inteira, por mês <em>estimado</em></span><span class="muted">≈ ${Math.round(e.total)} €</span></div>
      <table class="cost-table">${e.items.map(i => `<tr><td>${esc(i.name)}<small>${esc(i.note)}</small></td><td>≈ ${Math.round(i.kwh)} kWh</td><td><b>≈ ${fmtEur(i.eur)}</b></td></tr>`).join('')}
        <tr><td>Potência contratada<small>fixo</small></td><td></td><td><b>${fmtEur(e.fixed)}</b></td></tr></table>
      <p class="cost-note">Valores típicos, não medidos. Energia ≈ ${Math.round(e.kwh)} kWh ao preço médio de ${fmtPrice(e.price)}. Não somar ao medido.</p>
    </article>`;
  el.innerHTML = `
    <div class="cost-kpis">
      <article class="glass card"><small>Hoje</small><b>${fmtEur(c.today.eur)}</b><span>${fmtKwh2(c.today.kwh)} kWh · ${fmtKwh2(c.today.kwhVazio)} em vazio</span></article>
      <article class="glass card"><small>Este mês (registado)</small><b>${fmtEur(c.month.eur)}</b><span>${c.projection == null ? 'estimativa do mês após 7 dias completos' : `estimativa do mês: ${fmtEur(c.projection)}`}</span></article>
      <article class="glass card"><small>Agora: ${c.period.vazio ? 'vazio' : 'fora de vazio'}</small><b>${fmtPrice(c.period.price)}</b><span>${c.period.vazio ? `fora de vazio às ${c.period.until}h` : `vazio (mais barato) às ${c.period.until}h`}</span></article>
      <article class="glass card"><small>Potência contratada</small><b>${fmtEur(c.fixed.month)}</b><span>por mês · ${fmtEur(c.fixed.day)}/dia</span></article>
    </div>
    <article class="glass card">
      <div class="ev-card-head"><span>Custo por dia · 14 dias</span><span class="cost-legend"><i class="fora"></i>fora de vazio <i class="vazio"></i>vazio</span></div>
      <div class="cost-chart">${bars}</div>
    </article>
    <article class="glass card">
      <div class="ev-card-head"><span>Por aparelho</span><span class="muted">hoje · mês</span></div>
      ${rows ? `<table class="cost-table">${rows}</table>` : '<p class="muted">A recolher dados. Aparece quando um aparelho gastar energia.</p>'}
    </article>
    <p class="cost-note">Só o que é medido (${c.measured.map(esc).join(', ') || 'nenhum aparelho'}), desde ${c.since ? day(c.since) : 'hoje'}. Não é a fatura da casa. Preços com IVA, sem descontos nem taxas fixas.</p>
    ${estimate}`;
}
function openEnergy() {
  document.body.classList.add('energy-open');
  document.getElementById('energy-view').hidden = false;
  renderEnergyView();
}
function closeEnergy() {
  document.body.classList.remove('energy-open');
  document.getElementById('energy-view').hidden = true;
  requestRender();
}
document.getElementById('energy-open').addEventListener('click', openEnergy);
document.getElementById('energy-close').addEventListener('click', closeEnergy);
document.querySelectorAll('.floor-btn').forEach(b => b.addEventListener('click', closeEnergy));
document.querySelectorAll('#ev-range button').forEach(b => b.addEventListener('click', () => {
  energyRange = b.dataset.range;
  document.querySelectorAll('#ev-range button').forEach(x => x.classList.toggle('active', x === b));
  renderChart();
}));
if (ENERGY_SIM) {
  refreshEnergySim();
  setInterval(refreshEnergySim, 60 * 1000);
}

// ---------------------------------------------------------------------------
// ANIMAIS (simulado até haver Frigate/câmaras Tapo e Petkit ligados ao Home Assistant)
// Simba e Snow (gatos), Vicky e Lucky (cães). Lucky: Spitz alemão médio, dourado.
// ---------------------------------------------------------------------------
const PETS = [
  { id: 'simba', name: 'Simba', species: 'gato', breed: 'Persa', color: '#e6b880', kg: 5.2 },
  { id: 'snow', name: 'Snow', species: 'gato', breed: 'Persa', color: 'conic-gradient(#f6f4f0 0 55%,#3a3638 0 80%,#d99a5a 0)', kg: 4.1 },
  { id: 'vicky', name: 'Vicky', species: 'cão', breed: 'Spitz anão', color: '#1c1a1b', ink: '#e6bb80' },
  { id: 'lucky', name: 'Lucky', species: 'cão', breed: 'Spitz alemão médio', color: '#dca25e' }
];
// Locais (coordenadas do piso; y = chão). Gatos só na varanda traseira e lavandaria do piso 2;
// Lucky sempre no jardim; a Vicky anda pela casa toda e muda de piso pela escada.
// via: pontos de passagem desde o centro do piso (NAV.hub) até ao local (portas, corredores)
const PLACES = {
  jardimA: { floor: '1', label: 'Jardim', pos: [0.9, 0.08, 9.6], cam: true },
  jardimB: { floor: '1', label: 'Jardim (junto ao muro)', pos: [2.2, 0.08, 11.4], cam: true },
  jardimC: { floor: '1', label: 'Jardim (à porta)', pos: [-0.6, 0.08, 7.7], cam: true },
  salaRC: { floor: '1', label: 'Sala comum', pos: [1.4, 0.13, 3.4] },
  hall: { floor: '1', label: 'Hall', pos: [-1.5, 0.13, 5.4] },
  salaP2: { floor: '2', label: 'Sala', pos: [1.0, 0.15, 4.6] },
  cozinha: { floor: '2', label: 'Cozinha', pos: [0.9, 0.15, -2.6] },
  lavandaria: { floor: '2', label: 'Lavandaria', pos: [-2.0, 0.15, -5.1] },
  varanda: { floor: '2', label: 'Varanda traseira', pos: [1.2, 0.15, -7.15] },
  varandaB: { floor: '2', label: 'Varanda traseira', pos: [-0.6, 0.15, -7.15] },
  corredor3: { floor: '3', label: 'Corredor (piso 3)', pos: [-0.9, 0.15, -1.3] },
  suite: { floor: '3', label: 'Suíte', pos: [-0.3, 0.15, 4.7], via: [[0.55, -1.3], [0.55, -0.2], [0.65, 3.0]] },
  quartoA: { floor: '3', label: 'Quarto 1', pos: [-1.0, 0.15, -3.6], via: [[-0.5, -1.4], [-0.5, -2.5]] },
  quartoB: { floor: '3', label: 'Quarto 2', pos: [1.1, 0.15, -3.6], via: [[0.55, -1.4], [0.55, -2.5]] }
};
const VICKY_DAY = ['salaP2', 'cozinha', 'salaRC', 'suite', 'hall', 'salaP2', 'quartoA', 'corredor3', 'cozinha', 'salaRC', 'quartoB', 'salaP2'];
const petsFast = qs.has('petsfast');                  // ?petsfast: a Vicky muda de sítio a cada minuto (para ver)
const isNight = h => h >= 23 || h < 7;
function petsAt(h) {
  const slot = Math.floor(h * 2);                       // muda de sítio a cada 30 min
  const garden = ['jardimA', 'jardimB', 'jardimC'];
  const catSpots = ['varanda', 'lavandaria', 'varandaB', 'lavandaria'];
  const vSlot = petsFast ? Math.floor(Date.now() / 60000) : Math.floor(h * 3);   // a cada 20 min
  return {
    lucky: garden[slot % garden.length],
    vicky: isNight(h) && !petsFast ? 'suite' : VICKY_DAY[vSlot % VICKY_DAY.length],
    simba: catSpots[slot % catSpots.length],
    snow: catSpots[(slot + 1) % catSpots.length] === catSpots[slot % catSpots.length] ? 'lavandaria' : catSpots[(slot + 1) % catSpots.length]
  };
}
const fmtHM = h => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
function simHour() {
  if (qs.get('hour') !== null) return Number(qs.get('hour'));
  const d = new Date();
  return d.getHours() + d.getMinutes() / 60;
}

// Miniaturas 3D (estilizadas): Spitz (Lucky dourado médio, Vicky preta anã) e Persas (Simba amarelo, Snow branco/preto)
const petAnchors = {};
function petMesh(group, geo, mat, x, y, z, sx = 1, sy = 1, sz = 1) {
  const o = new THREE.Mesh(geo, mat);
  o.position.set(x, y, z);
  o.scale.set(sx, sy, sz);
  group.add(o);
  return o;
}
const SPH = new THREE.SphereGeometry(1, 18, 14);
const LEG = new THREE.CylinderGeometry(1, 1, 1, 8);
const mat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 });
const matEye = new THREE.MeshStandardMaterial({ color: 0x141010, roughness: 0.4 });
// Sombra suave por baixo (os animais não projetam sombra no mapa de sombras: andam sem obrigar a recalculá-lo)
const blobTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(0,0,0,0.55)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();
function addBlob(g, w, d) {
  const b = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
  b.rotation.x = -Math.PI / 2;
  b.position.y = 0.012;
  g.add(b);
}
// Pata com pivô na anca, para poder balançar ao andar
function addLeg(g, m, x, z, hip, len, r) {
  const pivot = new THREE.Group();
  pivot.position.set(x, hip, z);
  const leg = new THREE.Mesh(LEG, m);
  leg.scale.set(r, len, r);
  leg.position.y = -len / 2;
  pivot.add(leg);
  g.add(pivot);
  return pivot;
}
// Spitz (Lucky laranja-creme com cauda clara; Vicky preta com marcas castanhas): corpo fofo, juba,
// orelhas bicudas, cauda enrolada
function buildSpitz(body, chest, scale, { tail: tailColor, brows } = {}) {
  const g = new THREE.Group();
  const rig = new THREE.Group();          // corpo + cabeça + cauda (inclina ao sentar/deitar)
  g.add(rig);
  const mb = mat(body);
  const mc = mat(chest);
  petMesh(rig, SPH, mb, 0, 0.24, 0, 0.23, 0.17, 0.17);
  petMesh(rig, SPH, mc, 0.17, 0.30, 0, 0.12, 0.16, 0.16);
  const head = new THREE.Group();
  head.position.set(0.26, 0.42, 0);
  rig.add(head);
  petMesh(head, SPH, mb, 0, 0, 0, 0.11, 0.11, 0.11);
  petMesh(head, SPH, mc, 0.10, -0.03, 0, 0.06, 0.04, 0.045);
  petMesh(head, SPH, matEye, 0.16, -0.02, 0, 0.018, 0.018, 0.018);
  const legs = [];
  const eyes = [];
  const ears = [];
  [-1, 1].forEach(sd => {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.09, 10), mb);
    ear.position.set(-0.02, 0.11, sd * 0.055);
    head.add(ear);
    ears.push(ear);
    eyes.push(petMesh(head, SPH, matEye, 0.07, 0.03, sd * 0.045, 0.014, 0.014, 0.014));
    if (brows) petMesh(head, SPH, mat(brows), 0.075, 0.062, sd * 0.042, 0.012, 0.008, 0.012);
    legs.push(addLeg(g, mc, 0.12, sd * 0.08, 0.15, 0.15, 0.03));
    legs.push(addLeg(g, mc, -0.12, sd * 0.08, 0.15, 0.15, 0.03));
  });
  const tail = new THREE.Group();
  tail.position.set(-0.2, 0.36, 0);
  const tailMesh = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.045, 8, 16, Math.PI * 1.4), tailColor ? mat(tailColor) : mb);
  tailMesh.rotation.set(0, Math.PI / 2, 0.6);
  tailMesh.position.y = 0.04;
  tail.add(tailMesh);
  rig.add(tail);
  addBlob(g, 0.62, 0.42);
  g.scale.setScalar(scale);
  g.userData = { legs, eyes, ears, tail, rig, head, stride: 14, sitDrop: 0.03, lieDrop: 0.075, legR: 0.03, dog: true };
  return g;
}
// Persa (Simba creme-alaranjado; Snow branca com manchas pretas e laranja): corpo redondo, cara
// achatada, cauda farta
function buildPersian(base, patch, spots) {
  const g = new THREE.Group();
  const rig = new THREE.Group();
  g.add(rig);
  const mb = mat(base);
  const mp = patch ? mat(patch) : mb;
  petMesh(rig, SPH, mb, 0, 0.17, 0, 0.19, 0.13, 0.14);
  petMesh(rig, SPH, mp, -0.06, 0.21, 0, 0.12, 0.10, 0.13);
  const head = new THREE.Group();
  head.position.set(0.17, 0.27, 0);
  rig.add(head);
  petMesh(head, SPH, mp, 0, 0, 0, 0.11, 0.105, 0.115);
  petMesh(head, SPH, mb, 0.08, -0.02, 0, 0.04, 0.035, 0.05);
  petMesh(head, SPH, matEye, 0.105, -0.02, 0, 0.012, 0.012, 0.012);
  if (spots) {                                       // manchas laranja (tricolor)
    const ms = mat(spots);
    petMesh(head, SPH, ms, 0.0, 0.05, 0.06, 0.06, 0.05, 0.05);
    petMesh(rig, SPH, ms, -0.02, 0.27, -0.06, 0.09, 0.04, 0.07);
    petMesh(rig, SPH, ms, -0.12, 0.24, 0.07, 0.06, 0.04, 0.05);
  }
  const legs = [];
  const eyes = [];
  const ears = [];
  const matIris = new THREE.MeshStandardMaterial({ color: 0xc58a2c, roughness: 0.3 });
  [-1, 1].forEach(sd => {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.05, 8), mp);
    ear.position.set(-0.02, 0.10, sd * 0.06);
    ear.rotation.x = sd * 0.35;
    head.add(ear);
    ears.push(ear);
    eyes.push(petMesh(head, SPH, matIris, 0.08, 0.02, sd * 0.04, 0.014, 0.014, 0.014));
    legs.push(addLeg(g, mb, 0.09, sd * 0.07, 0.09, 0.09, 0.028));
    legs.push(addLeg(g, mb, -0.09, sd * 0.07, 0.09, 0.09, 0.028));
  });
  const tail = new THREE.Group();
  tail.position.set(-0.17, 0.18, 0);
  petMesh(tail, SPH, mp, -0.08, 0.02, 0, 0.13, 0.05, 0.05);
  rig.add(tail);
  addBlob(g, 0.5, 0.34);
  g.userData = { legs, eyes, ears, tail, rig, head, stride: 11, sitDrop: 0.015, lieDrop: 0.04, legR: 0.028, dog: false };
  return g;
}
const PET_MODELS = {
  lucky: () => buildSpitz(0xdca25e, 0xf3e2c4, 1.0, { tail: 0xf4ead8 }),
  vicky: () => buildSpitz(0x1c1a1b, 0xdcaa6c, 0.68, { brows: 0xe6bb80 }),
  simba: () => buildPersian(0xe6b880, 0xd9a065),
  snow: () => buildPersian(0xf6f4f0, 0x3a3638, 0xd99a5a)
};
const petRt = {};   // estado de animação por animal
PETS.forEach(p => {
  const a = new THREE.Object3D();
  floorGroups[1].add(a);
  const m = PET_MODELS[p.id]();
  a.add(m);
  a.rotation.y = Math.random() * Math.PI * 2;
  petAnchors[p.id] = a;
  if (PHONE) a.visible = false;                      // sem animais no telemóvel
  m.userData.legs.forEach(l => { l.userData.hip = l.position.y; });
  petRt[p.id] = { model: m, route: [], seg: null, pose: 'stand', act: null, actUntil: 0, actSide: 1, run: false, phase: Math.random() * 6 };
  sceneObjects[`pet_${p.id}`] = { mesh: a };
});

// ---- Movimento: rotas por pontos de passagem, com a escada entre pisos ----
// A escada é reta e empilhada: em cada piso sobe da frente (z 3,39) para trás (z -0,75), encostada à
// empena (x -3,05 … -1,98). Quem sobe sai no piso de cima junto ao topo e dá a volta pelo corredor.
const PET_FLOOR_Y = { 1: 0.13, 2: 0.15, 3: 0.15 };
const STAIR_X = -2.5;
const NAV = {
  hub: { 1: [-1.9, 4.3], 2: [-1.5, 3.95], 3: [-0.9, -1.3] },
  // do piso f para f+1: pé e 1.º degrau (piso f), último degrau e patamar (piso f+1), passagens no piso f+1
  up: {
    1: { foot: [STAIR_X, 3.8], bottom: [STAIR_X, 3.42], edge: [STAIR_X, -0.8], top: [STAIR_X, -1.15], after: [[-1.5, -1.15]] },
    2: { foot: [STAIR_X, 3.85], bottom: [STAIR_X, 3.42], edge: [STAIR_X, -0.8], top: [STAIR_X, -1.2], after: [] }
  }
};
const PLACE_RADIUS = { jardimA: 1.0, jardimB: 0.8, jardimC: 0.7, corredor3: 0.25, suite: 0.4 };
const petFloor = id => [1, 2, 3].find(f => floorGroups[f] === petAnchors[id].parent) ?? 1;
const petVisible = id => !!petAnchors[id].parent?.visible;
const petMoving = id => !!(petRt[id].seg || petRt[id].route.length);

function petRoute(fromKey, toKey, end) {
  const A = PLACES[fromKey];
  const B = PLACES[toKey];
  const fa = Number(A.floor);
  const fb = Number(B.floor);
  const wp = (f, [x, z], extra) => ({ f, x, z, y: PET_FLOOR_Y[f], ...extra });
  const out = [];
  (A.via || []).slice().reverse().forEach(q => out.push(wp(fa, q)));
  if (fa !== fb) {
    out.push(wp(fa, NAV.hub[fa]));
    for (let f = fa; f !== fb; f += fa < fb ? 1 : -1) {
      if (fa < fb) {
        const st = NAV.up[f];
        out.push(wp(f, st.foot), wp(f, st.bottom), wp(f + 1, st.edge, { stairs: true }), wp(f + 1, st.top));
        st.after.forEach(q => out.push(wp(f + 1, q)));
        out.push(wp(f + 1, NAV.hub[f + 1]));
      } else {
        const st = NAV.up[f - 1];
        st.after.slice().reverse().forEach(q => out.push(wp(f, q)));
        out.push(wp(f, st.top), wp(f, st.edge), wp(f - 1, st.bottom, { stairs: true }), wp(f - 1, st.foot));
        out.push(wp(f - 1, NAV.hub[f - 1]));
      }
    }
  }
  (B.via || []).forEach(q => out.push(wp(fb, q)));
  out.push({ f: fb, x: end[0], y: B.pos[1], z: end[1] });
  return out;
}
// manda o animal seguir pontos (cada um no seu piso); speed em m/s
function followRoute(id, pts, speed, run = false) {
  const rt = petRt[id];
  rt.route = pts.map(q => ({ ...q, speed }));
  rt.seg = null;
  rt.run = run;
  rt.pose = 'stand';
  rt.act = null;
  requestRender();
}
function walkTo(id, x, z, speed = 0.55, run = false) {
  const f = petFloor(id);
  followRoute(id, [{ f, x, z, y: petAnchors[id].position.y }], speed, run);
}
// salta para o fim da rota (piso escondido: ninguém vê o caminho)
function finishRoute(id) {
  const rt = petRt[id];
  const last = rt.route[rt.route.length - 1] || rt.seg?.w;
  rt.route = [];
  rt.seg = null;
  if (last) setPetAt(id, last.f, last.x, last.y, last.z);
}
function setPetAt(id, f, x, y, z) {
  const a = petAnchors[id];
  const fg = floorGroups[f];
  if (a.parent !== fg) {
    fg.add(a);
    setUnitAlpha(a, 1, 0, true);   // larga o desvanecimento do piso de onde veio; o novo, se estiver a meio, reaplica-o
  }
  a.position.set(x, y, z);
}
function startSeg(id, now) {
  const rt = petRt[id];
  const a = petAnchors[id];
  const w = rt.route.shift();
  const cf = petFloor(id);
  const to = new THREE.Vector3(w.x, w.y + (w.f - cf) * FH, w.z);   // destino nas coordenadas do piso atual
  const from = a.position.clone();
  const flat = Math.hypot(to.x - from.x, to.z - from.z);
  const dist = from.distanceTo(to);
  if (flat > 0.02) a.rotation.y = Math.atan2(-(to.z - from.z), to.x - from.x);   // o modelo olha para +x
  const slope = flat > 0.02 ? Math.atan2(to.y - from.y, flat) : 0;
  const speed = w.stairs ? Math.min(w.speed, 0.5) : w.speed;
  rt.seg = { from, to, w, t0: now, dur: Math.max(60, (dist / speed) * 1000), slope, stairs: !!w.stairs };
}
function randomSpot(id) {
  const key = petLoc[id];
  const c = PLACES[key].pos;
  const r = PLACE_RADIUS[key] ?? 0.45;
  const ang = Math.random() * Math.PI * 2;
  const d = r * (0.35 + Math.random() * 0.65);
  return [c[0] + Math.cos(ang) * d, c[2] + Math.sin(ang) * d];
}

// ---- Comportamentos: de vez em quando um animal visível faz alguma coisa ----
// poses que ficam (stand/sit/lie/sleep) e ações curtas (sniff/look/wag/groom/stretch/bark)
const PET_ACTS = {
  cão: [['walk', 28], ['sit', 14], ['lie', 9], ['sniff', 13], ['look', 10], ['wag', 9], ['stretch', 5], ['zoomies', 6], ['bark', 6]],
  gato: [['walk', 14], ['sit', 14], ['lie', 18], ['sleep', 10], ['groom', 20], ['look', 14], ['stretch', 8], ['tail', 8]]
};
const ACT_MS = { sniff: 2600, look: 2200, wag: 1800, groom: 3600, stretch: 1700, bark: 1300, tail: 2600 };
function pick(list) {
  let r = Math.random() * list.reduce((t, [, w]) => t + w, 0);
  return list.find(([, w]) => (r -= w) < 0)[0];
}
function petDo(id, what) {
  const p = PETS.find(q => q.id === id);
  const rt = petRt[id];
  const now = performance.now();
  if (what === 'walk') return walkTo(id, ...randomSpot(id), p.species === 'cão' ? 0.6 : 0.4);
  if (what === 'zoomies') {                           // corridinha às voltas
    const f = petFloor(id);
    const pts = [0, 1, 2, 3].map(() => { const [x, z] = randomSpot(id); return { f, x, z, y: petAnchors[id].position.y }; });
    return followRoute(id, pts, id === 'lucky' ? 1.7 : 1.2, true);
  }
  if (['sit', 'lie', 'sleep'].includes(what)) { rt.pose = what; rt.act = null; }
  else {
    if (what === 'groom' || what === 'tail') rt.pose = rt.pose === 'stand' ? 'sit' : rt.pose;
    if (what !== 'tail' && what !== 'wag' && what !== 'look' && rt.pose !== 'stand' && what !== 'groom') rt.pose = 'stand';
    rt.act = what;
    rt.actUntil = now + ACT_MS[what];
    rt.actSide = Math.random() < 0.5 ? -1 : 1;
  }
  requestRender();
}
function petWanderTick() {
  if (document.hidden) return;
  const idle = PETS.filter(p => petVisible(p.id) && !petMoving(p.id) && !(petRt[p.id].act && performance.now() < petRt[p.id].actUntil));
  if (!idle.length) return;
  const p = idle[Math.floor(Math.random() * idle.length)];
  const rt = petRt[p.id];
  if (isNight(simHour()) && !petsFast) {               // de noite dormem quase sempre
    if (rt.pose !== 'sleep' && Math.random() < 0.6) return petDo(p.id, 'sleep');
    if (Math.random() < 0.85) return;
  }
  if (rt.pose === 'sleep' && Math.random() < 0.6) return;   // não acorda à primeira
  let acts = PET_ACTS[p.species];
  if (p.id !== 'lucky') acts = acts.filter(([a]) => a !== 'bark');
  petDo(p.id, pick(acts));
}
setInterval(petWanderTick, 6500);              // um animal de cada vez, de ~6 em ~6 s (poupa GPU no tablet)

const smooth01 = x => x * x * (3 - 2 * x);
// ---------------------------------------------------------------------------
// Animações dos dispositivos: cortinados em onda (abrir/fechar) e "vento" do AC ligado.
// ---------------------------------------------------------------------------
var acFx = null;          // key -> { ribbons: [] }  (criado na 1.ª vez)
function makeWindTextures() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 16;
  const g = c.getContext('2d');
  for (let i = 0; i < 7; i++) {                 // traços de ar soltos que vão deslizar
    const x = Math.random() * 256;
    const w = 30 + Math.random() * 60;
    const gr = g.createLinearGradient(x, 0, x + w, 0);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.5, 'rgba(255,255,255,0.95)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(x, 3 + Math.random() * 6, w, 5);
  }
  const map = new THREE.CanvasTexture(c);
  map.wrapS = THREE.RepeatWrapping;
  const a = document.createElement('canvas');
  a.width = 64; a.height = 4;
  const ga = a.getContext('2d');
  const gra = ga.createLinearGradient(0, 0, 64, 0);   // aparece à saída do AC e dissolve-se
  gra.addColorStop(0, '#000'); gra.addColorStop(0.12, '#fff'); gra.addColorStop(0.6, '#888'); gra.addColorStop(1, '#000');
  ga.fillStyle = gra;
  ga.fillRect(0, 0, 64, 4);
  return { map, alpha: new THREE.CanvasTexture(a) };
}
function initAcFx() {
  acFx = {};
  const tex = makeWindTextures();
  Object.entries(state.devices).filter(([, d]) => d.type === 'ac').forEach(([key]) => {
    const o = sceneObjects[key];
    if (!o?.mesh) return;
    const ribbons = [];
    for (let r = 0; r < 4; r++) {
      // fita curva: sai em frente (z local) e desce devagar
      const geo = new THREE.PlaneGeometry(1, 0.16, 24, 1);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const u = p.getX(i) + 0.5;               // 0..1 ao longo do jato
        const len = 1.6 + r * 0.25;
        p.setXYZ(i, (r - 1.5) * 0.2, -0.08 - u * u * 0.9 + p.getY(i) * 0.4, 0.14 + u * len);
      }
      geo.computeVertexNormals();
      const map = tex.map.clone();
      map.repeat.set(1.5, 1);
      map.offset.x = Math.random();
      const mat = new THREE.MeshBasicMaterial({ map, alphaMap: tex.alpha, color: 0x7cc8f2, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.userData.speed = 0.55 + r * 0.08;
      o.mesh.add(m);
      ribbons.push(m);
    }
    acFx[key] = { ribbons, level: 0 };
  });
}
// devolve true enquanto algo se mexe (o ciclo continua a desenhar)
function updateDeviceFx(dt) {
  let active = false;
  ['cortina_sala', 'cortina_suite'].forEach(k => {
    const o = sceneObjects[k];
    const d = state.devices[k];
    if (!o?.panels || !d) return;
    const want = d.state ? 1 : 0;                 // aberto = franzido junto ao bordo
    if (Math.abs(o.curtainT - want) < 0.001) return;
    o.curtainT = THREE.MathUtils.damp(o.curtainT, want, 2.2, dt);
    if (Math.abs(o.curtainT - want) < 0.002) o.curtainT = want;
    const t = o.curtainT;
    o.panels.forEach(m => {
      const u = m.userData;
      m.scale.x = THREE.MathUtils.lerp(u.closedW, u.openW, t) * u.dir;
      m.scale.z = THREE.MathUtils.lerp(0.045, 0.09, t);   // estendido: dobras suaves; franzido: fundas
    });
    active = true;
  });
  if (!acFx) initAcFx();
  Object.entries(acFx).forEach(([k, fx]) => {
    const d = state.devices[k];
    const on = !!d?.state && (!d.offline || DEMO);
    const target = on && (activeFloor === 'all' || activeFloor === d.floor) ? 1 : 0;
    if (target === 0 && fx.level === 0) return;
    fx.level = THREE.MathUtils.damp(fx.level, target, 3, dt);
    if (fx.level < 0.01 && target === 0) fx.level = 0;
    fx.ribbons.forEach(m => {
      m.visible = fx.level > 0;
      m.material.opacity = 0.9 * fx.level;
      m.material.map.offset.x -= dt * m.userData.speed;
    });
    active = true;
  });
  return active;
}

// ?demo=1: modo de teste — liga/desliga todos os dispositivos a cada 8 s, só neste ecrã
// (inclui planeados e offline; nada é enviado ao servidor)
var demoOn = true;
function demoApply() {
  Object.values(state.devices).forEach(d => {
    if (['camera', 'hub', 'solar'].includes(d.type)) return;
    setDeviceState(d, demoOn);
  });
}
if (DEMO) {
  setInterval(() => { demoOn = !demoOn; demoApply(); updateAll(); requestRender(); }, 8000);
}

function updatePets(dt, now) {
  if (PHONE) return false;                          // os animais (simulados) não existem no telemóvel
  let active = false;
  PETS.forEach(p => {
    const rt = petRt[p.id];
    const a = petAnchors[p.id];
    const m = rt.model;
    const u = m.userData;
    if (!petVisible(p.id)) { if (petMoving(p.id)) finishRoute(p.id); return; }
    // --- deslocação ---
    let walking = false;
    if (!rt.seg && rt.route.length) startSeg(p.id, now);
    if (rt.seg) {
      const sg = rt.seg;
      const k = Math.min(1, (now - sg.t0) / sg.dur);
      a.position.lerpVectors(sg.from, sg.to, k);
      if (sg.stairs) a.position.y += Math.abs(Math.sin(k * 15 * Math.PI)) * 0.035;   // degrau a degrau
      walking = true;
      if (k >= 1) {
        const w = sg.w;
        if (w.f !== petFloor(p.id)) setPetAt(p.id, w.f, w.x, w.y, w.z);
        rt.seg = null;
        if (!rt.route.length) {
          walking = false;
          rt.run = false;
          if (isNight(simHour()) && !petsFast) rt.pose = 'sleep';
          else if (Math.random() < 0.35) rt.pose = p.species === 'gato' && Math.random() < 0.5 ? 'lie' : 'sit';
        } else startSeg(p.id, now);
      }
    }
    const act = rt.act && now < rt.actUntil ? rt.act : null;
    if (rt.act && !act) rt.act = null;
    const pose = walking ? 'stand' : rt.pose;
    if (walking || act) { rt.phase += dt * u.stride * (rt.run ? 1.7 : 1); active = true; }
    // --- alvos da pose ---
    const s = walking ? Math.sin(rt.phase) : 0;
    const amp = rt.run ? 0.9 : 0.55;
    let rigY = walking ? Math.abs(Math.sin(rt.phase)) * (rt.run ? 0.045 : 0.018) : 0;
    let rigRz = 0;
    let headRz = walking ? Math.sin(rt.phase * 0.5) * 0.06 : 0;
    let headRy = 0;
    let legF = 0; let legB = 0; let legDrop = 0;
    let eyeY = 1;
    if (pose === 'sit') { rigRz = 0.42; rigY = -u.sitDrop; legB = 1.25; legF = -0.05; }
    if (pose === 'lie' || pose === 'sleep') { rigY = -u.lieDrop; legF = 1.45; legB = -1.45; legDrop = 1; }
    if (pose === 'sleep') { headRz = -0.32; headRy = 0.45; eyeY = 0.15; }
    let tailX = walking ? Math.sin(now * (rt.run ? 0.03 : 0.018)) * 0.5 : 0;
    let tailY = 0;
    if (act === 'sniff') { headRz = -0.5 + Math.sin(now * 0.025) * 0.07; tailX = Math.sin(now * 0.02) * 0.3; }
    if (act === 'look') headRy = 0.75 * rt.actSide;
    if (act === 'wag') { tailX = Math.sin(now * 0.035) * 0.7; headRz = 0.12; }
    if (act === 'bark') { headRz = 0.25 + Math.abs(Math.sin(now * 0.025)) * 0.18; tailX = Math.sin(now * 0.03) * 0.4; }
    if (act === 'groom') { headRz = -0.55 + Math.sin(now * 0.012) * 0.12; headRy = 0.5 * rt.actSide; }
    if (act === 'tail') tailY = Math.sin(now * 0.006) * 0.45;
    if (act === 'stretch') { rigRz = -0.32; rigY = -0.02; legF = 0.75; legB = -0.1; headRz = 0.2; }
    if (!u.dog && !walking && !act && pose !== 'sleep') tailY = 0;
    // --- aplica com amortecimento (e vê se ainda se mexe) ---
    let diff = 0;
    const dmp = (o, key, target, l = 10) => { const v = THREE.MathUtils.damp(o[key], target, l, dt); diff += Math.abs(target - v); o[key] = v; };
    dmp(u.rig.position, 'y', rigY, 14);
    dmp(u.rig.rotation, 'z', rigRz, 8);
    dmp(u.head.rotation, 'z', headRz, 10);
    dmp(u.head.rotation, 'y', headRy, 6);
    dmp(u.tail.rotation, 'x', tailX, 14);
    dmp(u.tail.rotation, 'y', tailY, 8);
    dmp(m.rotation, 'z', rt.seg ? rt.seg.slope : 0, 10);
    u.legs.forEach((leg, i) => {
      const front = i % 2 === 0;
      const gait = (i === 0 || i === 3 ? s : -s) * amp;          // trote: pares em diagonal
      dmp(leg.rotation, 'z', walking ? gait : front ? legF : legB, walking ? 18 : 9);
      dmp(leg.position, 'y', legDrop ? u.legR + 0.005 : leg.userData.hip, 9);
    });
    u.eyes.forEach(e => dmp(e.scale, 'y', 0.014 * eyeY, 12));
    if (diff > 0.003) active = true;
  });
  return active;
}

let petLoc = petsAt(simHour());
function petEnd(id, key) {                             // lugar final (lado a lado se partilham o sítio)
  const pl = PLACES[key];
  const same = PETS.filter(q => petLoc[q.id] === key);
  const k = same.findIndex(q => q.id === id);
  return [pl.pos[0] + k * 0.5, pl.pos[2]];
}
let petsHold = false;                                   // domoPets.hold(): o horário deixa de os mudar (testes)
function placePets(initial = false) {
  if (petsHold && !initial) return;
  const prevLoc = petLoc;
  petLoc = petsAt(simHour());
  PETS.forEach(p => { if (!initial && petMoving(p.id)) petLoc[p.id] = prevLoc[p.id]; });   // a meio do caminho: espera que chegue
  PETS.forEach(p => {
    const key = petLoc[p.id];
    const pl = PLACES[key];
    const end = petEnd(p.id, key);
    const moved = prevLoc[p.id] !== key;
    if (!initial && moved && petVisible(p.id)) {        // muda de sítio a andar (a Vicky usa a escada)
      followRoute(p.id, petRoute(prevLoc[p.id], key, end), p.species === 'cão' ? 0.75 : 0.5);
      return;
    }
    if (!initial && !moved) return;
    petRt[p.id].route = [];
    petRt[p.id].seg = null;
    setPetAt(p.id, Number(pl.floor), end[0], pl.pos[1], end[1]);
    if (isNight(simHour()) && !petsFast) petRt[p.id].pose = 'sleep';
  });
}
// para testar à mão na consola: domoPets.go('vicky', 'suite') · domoPets.act('lucky', 'zoomies')
window.domoPets = {
  go(id, key, speed = 0.75) {
    if (!PLACES[key]) return Object.keys(PLACES);
    if (petMoving(id)) finishRoute(id);
    const from = petLoc[id];
    petLoc = { ...petLoc, [id]: key };
    if (petVisible(id)) followRoute(id, petRoute(from, key, petEnd(id, key)), speed);
    else setPetAt(id, Number(PLACES[key].floor), ...(([x, z]) => [x, PLACES[key].pos[1], z])(petEnd(id, key)));
    return key;
  },
  act: (id, what) => petDo(id, what),
  focus: id => focusPet(id),
  hold: (on = true) => { petsHold = on; },
  where: () => Object.fromEntries(PETS.map(p => [p.id, { place: petLoc[p.id], floor: petFloor(p.id), moving: petMoving(p.id), pose: petRt[p.id].pose, y: +petAnchors[p.id].position.y.toFixed(2), vis: petVisible(p.id), route: petRt[p.id].route.length }]))
};

// Etiquetas dos animais no 3D
PETS.forEach(p => {
  const L = {
    id: `pet-${p.id}`, key: `pet_${p.id}`, pet: true, icon: 'i-paw', pointDy: p.species === 'cão' ? 0.42 : 0.3, dy: 0.75,
    get floors() { return ['all', String(petFloor(p.id))]; },
    text: () => `<b>${p.name}</b>`
  };
  const el = document.createElement('button');
  el.className = 'tag pet';
  el.innerHTML = `<span class="tag-ic"><svg><use href="#i-paw"/></svg></span><span class="tag-text"></span>`;
  el.onclick = () => focusPet(p.id);
  labelLayer.appendChild(el);
  L.el = el;
  L.textEl = el.querySelector('.tag-text');
  LABELS.push(L);
});

function focusPet(id) {
  closePets();
  const f = petFloor(id);
  const D = goToFloor(String(f));
  const t = petAnchors[id].position.clone().add(new THREE.Vector3(0, 0.3 + (FLOOR_Y_ALL[f] ?? 0), 0));
  flyTo(t.clone().add(new THREE.Vector3(-3.0, 3.0, 4.0)), t, false, D || null);
}

// Painel
function renderPets() {
  const h = simHour();
  document.getElementById('pv-pets').innerHTML = PETS.map(p => {
    const pl = PLACES[petLoc[p.id]];
    const since = Math.max(0.1, (h % 3) + 0.2);
    const meta = p.species === 'gato'
      ? `${p.kg.toFixed(1).replace('.', ',')} kg · Petkit`
      : pl.cam ? 'Visto pela câmara do jardim' : 'Dentro de casa';
    return `<button class="glass pet-card" data-pet="${p.id}">
      <span class="pet-ava" style="background:${p.color};color:${p.ink || '#23261f'}">${p.name[0]}<span class="sp"><svg><use href="#i-paw"/></svg></span></span>
      <span>
        <div class="pet-name">${p.name}</div>
        <div class="pet-loc"><span class="dot"></span>${petMoving(p.id) ? `A ir para: ${pl.label}` : pl.label}</div>
        <div class="pet-meta">${p.breed ? `${p.breed} · ` : ''}${meta} · há ${Math.round(since * 60)} min</div>
      </span>
    </button>`;
  }).join('');
  document.querySelectorAll('.pet-card').forEach(b => { b.onclick = () => focusPet(b.dataset.pet); });

  // Câmara do jardim (enquadramento simulado com caixa de deteção)
  const frame = document.getElementById('pv-cam-frame');
  const luckyIn = PLACES[petLoc.lucky].cam;
  const vickyIn = false;   // a Vicky fica dentro de casa
  const dog = (x, y, s, color, label) => `
    <div class="bbox" style="left:${x}%;top:${y}%;width:${16 * s}%;height:${24 * s}%"><span>${label}</span></div>
    <svg class="dog" viewBox="0 0 60 44" style="left:${x + 1.5}%;top:${y + 3}%;width:${13 * s}%;height:${19 * s}%">
      <ellipse cx="28" cy="26" rx="18" ry="11" fill="${color}"/><circle cx="44" cy="16" r="9" fill="${color}"/>
      <path d="M40 9 l3-8 4 7z M47 9 l4-7 1 9z" fill="${color}"/><path d="M11 22 c-9-8-2-18 6-10" stroke="${color}" stroke-width="7" fill="none" stroke-linecap="round"/>
      <rect x="16" y="32" width="4" height="10" fill="${color}"/><rect x="34" y="32" width="4" height="10" fill="${color}"/><circle cx="51" cy="17" r="1.6" fill="#1d1611"/>
    </svg>`;
  frame.innerHTML = `<div class="wall"></div><span class="rec"><i></i>AO VIVO · simulado</span>
    ${luckyIn ? dog(44, 50, 1, '#e2ad5c', 'Lucky · cão 94%') : ''}
    ${vickyIn ? dog(16, 56, 0.85, '#c9a58a', 'cão 88%') : ''}
    <span class="note">${luckyIn || vickyIn ? 'Frigate · deteção local' : 'Sem animais no jardim'}</span>`;
  document.getElementById('pv-cam-time').textContent = fmtHM(h);

  // Linha do tempo de deteções (por hora)
  const counts = [];
  for (let hr = 0; hr < 24; hr++) {
    const pl = petsAt(hr + 0.5);
    counts.push(hr <= h && hr >= 7 && hr <= 21 ? 1 + ((hr * 7) % 5) : 0);   // o Lucky passa o dia no jardim
  }
  const max = Math.max(1, ...counts);
  document.getElementById('pv-cam-count').textContent = `${counts.reduce((a, b) => a + b, 0)} deteções`;
  document.getElementById('pv-timeline').innerHTML = counts.map((c, i) =>
    `<rect x="${i * 20 + 2}" y="${52 - (c / max) * 44}" width="16" height="${(c / max) * 44}" rx="3" fill="${c ? '#e2ad5c' : 'rgba(255,255,255,0.08)'}"/>`
  ).join('') + [0, 6, 12, 18].map(hr => `<text x="${hr * 20 + 2}" y="68">${hr}h</text>`).join('');

  // Petkit
  const visits = { simba: Math.min(4, 1 + Math.floor(h / 6)), snow: Math.min(3, Math.floor(h / 8) + (h > 8 ? 1 : 0)) };
  const waste = Math.min(95, 22 + Math.round(h * 2.6));
  document.getElementById('pv-litter').innerHTML = PETS.filter(p => p.species === 'gato').map(p => `
    <div class="litter-row">
      <span class="pet-ava" style="background:${p.color};color:${p.ink || '#23261f'}">${p.name[0]}</span>
      <div><b>${p.name}</b><div class="pet-meta">peso ${p.kg.toFixed(1).replace('.', ',')} kg · estável</div></div>
      <div class="lv"><b>${visits[p.id]}</b> idas hoje</div>
    </div>`).join('') + `
    <div class="litter-status">
      <span class="chip">Areia 68%</span>
      <span class="chip" style="${waste > 75 ? 'color:var(--amber)' : ''}">Caixote ${waste}%</span>
      <span class="chip">Última limpeza ${fmtHM(Math.max(0, h - 0.6))}</span>
    </div>`;

  // Alertas
  const alerts = [];
  if (luckyIn) alerts.push({ ok: true, t: 'Lucky está no jardim', p: 'A câmara do jardim está a acompanhá-lo.' });
  if (waste > 75) alerts.push({ t: 'Caixote do Petkit quase cheio', p: `${waste}% — convém esvaziar hoje.` });
  if (state.devices.portao_garagem?.state && (luckyIn || vickyIn)) alerts.push({ t: 'Portão da garagem aberto', p: 'Há cães cá fora — confirma que não saem.' });
  alerts.push({ ok: true, t: 'Portão do jardim', p: 'Sem sensor ainda — um sensor de contacto avisa se ficar aberto.' });
  document.getElementById('pv-alert-count').textContent = `${alerts.filter(a => !a.ok).length} por ver`;
  document.getElementById('pv-alerts').innerHTML = alerts.map(a => `
    <div class="alert-row"><span class="a-ic ${a.ok ? 'ok' : ''}"><svg><use href="#${a.ok ? 'i-paw' : 'i-bolt'}"/></svg></span>
      <div><b>${a.t}</b><p>${a.p}</p></div></div>`).join('');
}
function openPets() {
  closeEnergy();
  document.body.classList.add('pets-open');
  document.getElementById('pets-open').classList.add('active');
  document.getElementById('pets-view').hidden = false;
  renderPets();
}
function closePets() {
  document.body.classList.remove('pets-open');
  document.getElementById('pets-open').classList.remove('active');
  document.getElementById('pets-view').hidden = true;
  requestRender();
}
document.getElementById('pets-open').addEventListener('click', () => (document.body.classList.contains('pets-open') ? closePets() : openPets()));
document.getElementById('pets-close').addEventListener('click', closePets);
document.querySelectorAll('.floor-btn').forEach(b => b.addEventListener('click', closePets));
document.getElementById('energy-open').addEventListener('click', closePets);
placePets(true);
setInterval(() => {
  placePets();
  updateLabelContent();
  if (document.body.classList.contains('pets-open')) renderPets();
  requestRender();
}, 60 * 1000);

// ---------------------------------------------------------------------------
// DEFINIÇÕES (⚙️): mostrar/ocultar elementos + preferências, guardadas neste tablet (localStorage)
// ---------------------------------------------------------------------------
const SETTINGS_KEY = 'domo.settings';
const SETTINGS_DEFAULT = {
  roof: false, labels: true, petLabels: true, petModels: true,
  cardEnergy: true, cardClimate: true, cardScenes: true, planned: true, weatherPill: true,
  natal: 'auto', ao: true, quality: 'auto', idleMin: 2, tabletAo: true, tabletQuality: 'auto', quickKeys: null, wxSim: 'auto', stOnly: false
};
var settings = (() => {   // var: pode ser consultado (como undefined) antes desta linha correr
  try { return { ...SETTINGS_DEFAULT, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { return { ...SETTINGS_DEFAULT }; }
})();
// As do tablet (mostrar/ocultar, modo ambiente, qualidade e AO do tablet) guardam-se no servidor e chegam
// ao tablet pelo SSE. A qualidade e a AO do PC (quality, ao) ficam só no localStorage do PC.
const SHARED_KEYS = ['roof', 'labels', 'petLabels', 'petModels', 'cardEnergy', 'cardClimate', 'cardScenes', 'planned', 'weatherPill', 'idleMin', 'natal', 'tabletAo', 'tabletQuality', 'quickKeys', 'wxSim', 'stOnly'];
function cacheSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* modo privado: fica só nesta sessão */ }
}
// Envia só as chaves mudadas: outro aparelho com valores antigos em cache não apaga os do tablet.
// pendingSettings guarda o que este aparelho acabou de pedir, para o eco do SSE de um pedido anterior
// não desfazer por momentos uma mudança feita a seguir.
// Um pedido que falha repõe o último valor do servidor; um que não volta deixa de contar após 8 s.
const pendingSettings = new Map();               // chave → { v, t }
let lastRemoteSettings = {};
function saveSettings(keys = SHARED_KEYS) {
  cacheSettings();
  const send = keys.filter(k => SHARED_KEYS.includes(k));
  if (!backendOnline || !send.length) return Promise.resolve();
  const body = Object.fromEntries(send.map(k => [k, settings[k]]));
  send.forEach(k => pendingSettings.set(k, { v: settings[k], t: performance.now() }));
  const fail = () => {
    const back = send.filter(k => pendingSettings.get(k)?.v === body[k] && k in lastRemoteSettings);
    send.forEach(k => { if (pendingSettings.get(k)?.v === body[k]) pendingSettings.delete(k); });
    back.forEach(k => { settings[k] = lastRemoteSettings[k]; });
    if (back.length) {
      cacheSettings();
      applySettings(back);
      if (!document.getElementById('settings-panel').hidden) renderSettings();
    }
    toast('Definições não guardadas no servidor', 'i-wifi', true);
  };
  return fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).then(r => { if (!r.ok) fail(); }).catch(fail);
}
// Definições vindas do servidor: só se aplica quando algo mudou (cada atualização do SSE traz tudo,
// e aplicar sem mudança reiniciaria a contagem do modo ambiente)
function applyRemoteSettings(remote) {
  if (!remote || typeof remote !== 'object') return;
  lastRemoteSettings = { ...remote };
  // o nosso pedido mais recente para a chave ainda não voltou: ignora valores intermédios até ele chegar
  const now = performance.now();
  pendingSettings.forEach((p, k) => { if (remote[k] === p.v || now - p.t > 8000) pendingSettings.delete(k); });
  const changed = SHARED_KEYS.filter(k => !pendingSettings.has(k) && k in remote && JSON.stringify(remote[k]) !== JSON.stringify(settings[k]));   // quickKeys é uma lista
  if (!changed.length) return;
  changed.forEach(k => { settings[k] = remote[k]; });
  cacheSettings();
  // só se aplica ao arrancar; recarrega só se ficou guardada (sem localStorage voltaria ao valor
  // antigo, o SSE traria o novo outra vez e o tablet recarregaria sem fim)
  if (!OPERATOR && changed.includes('tabletQuality') && qualityPersisted()) { location.reload(); return; }
  applySettings(changed);
  if (!document.getElementById('settings-panel').hidden) renderSettings();
}
const SETTINGS_UI = [
  { group: 'Mostrar no 3D' },
  { k: 'roof', label: 'Painéis solares na cobertura' },
  { k: 'labels', label: 'Etiquetas dos dispositivos' },
  { k: 'petLabels', label: 'Etiquetas dos animais' },
  { k: 'petModels', label: 'Animais em miniatura' },
  { k: 'natal', label: 'Modo Natal', options: [['auto', 'Automático'], ['on', 'Ligado'], ['off', 'Desligado']], note: 'automático: 1 dez a 6 jan' },
  { group: 'Mostrar no ecrã' },
  { k: 'cardEnergy', label: 'Cartão Energia Hoje', note: 'só no operador' },
  { k: 'cardClimate', label: 'Cartão Clima & Conforto' },
  { k: 'cardScenes', label: 'Cenas' },
  { k: 'stOnly', label: 'Só o que está na SmartThings', note: 'teste' },
  { k: 'weatherPill', label: 'Meteorologia na barra de topo' },
  { group: 'Simulação do tempo' },
  { k: 'wxSim', label: 'Tempo no 3D', options: [['auto', 'IPMA'], ['sun', 'Sol'], ['cloud', 'Nublado'], ['rain', 'Chuva'], ['storm', 'Trovoada'], ['snow', 'Neve'], ['fog', 'Nevoeiro']], note: 'IPMA: só no modo ambiente, conforme a previsão; os outros mostram-se sempre' },
  { group: 'Modo ambiente' },
  { k: 'idleMin', label: 'Modo ambiente após', options: [[0.25, '15 s'], [0.5, '30 s'], [2, '2 min'], [5, '5 min'], [0, 'Nunca']] },
  { group: 'Desempenho do tablet' },
  { k: 'tabletAo', label: 'Oclusão ambiente (qualidade em repouso)' },
  { k: 'tabletQuality', label: 'Qualidade', options: [['auto', 'Auto'], ['low', 'Leve'], ['high', 'Alta']], note: 'o tablet recarrega' },
  { group: 'Desempenho deste PC', op: true },
  { k: 'ao', label: 'Oclusão ambiente (qualidade em repouso)', op: true },
  { k: 'quality', label: 'Qualidade', options: [['auto', 'Auto'], ['low', 'Leve'], ['high', 'Alta']], note: 'aplica ao recarregar', op: true }
];

// changed: chaves mudadas (null = todas). A cobertura só se reconcilia quando é ela que muda; senão uma
// mudança qualquer levaria a câmara para "Casa" quando se está num piso com os painéis guardados
function applySettings(changed = null) {
  const b = document.body;
  b.classList.toggle('hide-dev-labels', !settings.labels);
  b.classList.toggle('hide-pet-labels', !settings.petLabels);
  b.classList.toggle('hide-card-energy', !settings.cardEnergy);
  b.classList.toggle('hide-card-climate', !settings.cardClimate);
  b.classList.toggle('hide-scenes', !settings.cardScenes);
  b.classList.toggle('hide-wx', !settings.weatherPill);
  Object.values(petAnchors).forEach(a => a.children.forEach(c => { c.visible = settings.petModels; }));
  if ((!changed || changed.includes('roof')) && settings.roof !== showRoof) window.toggleRoof();
  if ((!changed || changed.includes('wxSim')) && typeof startWeatherFx === 'function' && (changed || wxFx)) {
    if (ambient || wxForced()) startWeatherFx(); else stopWeatherFx();
    requestRender();
  }
  if (gtaoPass) gtaoPass.enabled = OPERATOR ? settings.ao : settings.tabletAo;
  applyNatal();
  resetIdle();
  updateFraming();
  updateAll();
  invalidateShadows();
}

// Modo Natal: árvore, prendas, luzes no jardim e coroa. 'auto' liga de 1 de dezembro a 6 de janeiro
// (?natal=1 / ?natal=0 forçam, para testar). O pisca-pisca é só um ou outro conjunto de lâmpadas, a cada ~1 s
let natalTimer = null;
let natalPhase = 0;
function natalOn() {
  const q = qs.get('natal');
  if (q === '1' || q === '0') return q === '1';
  if (settings.natal === 'on') return true;
  if (settings.natal === 'off') return false;
  const d = new Date();
  return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6);
}
function natalGreeting() {
  const d = new Date(), m = d.getMonth(), day = d.getDate();
  if (m === 11 && (day === 24 || day === 25)) return 'Feliz Natal';
  if ((m === 11 && day === 31) || (m === 0 && day === 1)) return 'Feliz Ano Novo';
  return 'Boas Festas';
}
function applyNatal() {
  const on = natalOn();
  natal.groups.forEach(g => { g.visible = on; });
  document.body.classList.toggle('natal', on);
  if (on && !natalTimer) {
    natal.twinkle(natalPhase);
    natalTimer = setInterval(() => {
      if (document.hidden) return;
      natalPhase ^= 1;
      natal.twinkle(natalPhase);
      requestRender();
    }, 1100);
  } else if (!on && natalTimer) {
    clearInterval(natalTimer);
    natalTimer = null;
  }
  invalidateShadows();
  requestRender();
}

function renderSettings() {
  const el = document.getElementById('settings-list');
  el.innerHTML = SETTINGS_UI.filter(it => OPERATOR || !it.op).map(it => {
    if (it.group) return `<div class="set-group">${it.group}</div>`;
    if (it.options) {
      return `<div class="set-row${it.options.length > 4 ? ' set-wide' : ''}"><span>${it.label}${it.note ? `<small>${it.note}</small>` : ''}</span>
        <div class="seg mini">${it.options.map(([v, t]) => `<button data-k="${it.k}" data-v="${v}" class="${String(settings[it.k]) === String(v) ? 'active' : ''}">${t}</button>`).join('')}</div></div>`;
    }
    return `<button class="set-row set-toggle ${settings[it.k] ? 'on' : ''}" data-k="${it.k}"><span>${it.label}${it.note ? `<small>${it.note}</small>` : ''}</span><span class="toggle"></span></button>`;
  }).join('') + '<button class="set-reset" id="settings-reset">Repor predefinições</button>';
  el.querySelectorAll('.set-toggle').forEach(b => {
    b.onclick = () => { settings[b.dataset.k] = !settings[b.dataset.k]; saveSettings([b.dataset.k]); applySettings([b.dataset.k]); renderSettings(); };
  });
  el.querySelectorAll('.seg.mini button').forEach(b => {
    b.onclick = () => {
      const v = b.dataset.v;
      settings[b.dataset.k] = isNaN(Number(v)) ? v : Number(v);
      const saved = saveSettings([b.dataset.k]);
      if (reloadForQuality([b.dataset.k], saved)) return;
      applySettings([b.dataset.k]);
      renderSettings();
    };
  });
  document.getElementById('settings-reset').onclick = () => {
    const q = settings.tabletQuality;
    Object.assign(settings, SETTINGS_DEFAULT);
    const saved = saveSettings();
    if (settings.tabletQuality !== q && reloadForQuality(['tabletQuality'], saved)) return;
    applySettings();
    renderSettings();
  };
}
// No tablet a qualidade só se aplica ao arrancar: recarrega depois de o servidor a ter (senão o
// SSE traria o valor antigo e o tablet voltaria a recarregar para ele)
function qualityPersisted() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}').tabletQuality === settings.tabletQuality; } catch { return false; }
}
let qualityReloadSeq = 0;
function reloadForQuality(keys, saved) {
  if (OPERATOR || !keys.includes('tabletQuality') || !qualityPersisted()) return false;
  const seq = ++qualityReloadSeq;                 // dois toques seguidos: recarrega só depois do último
  saved.finally(() => { if (seq === qualityReloadSeq) location.reload(); });
  return true;
}
function toggleSettings(force) {
  const p = document.getElementById('settings-panel');
  const open = force ?? p.hidden;
  p.hidden = !open;
  if (!OPERATOR) document.documentElement.classList.toggle('settings-unlocked', open);
  document.getElementById('settings-open').classList.toggle('active', open);
  if (open) renderSettings();
}
document.getElementById('settings-open').addEventListener('click', (e) => { e.stopPropagation(); toggleSettings(); });
// Tablet: as definições não têm botão. Abrem com um toque longo de 2 s no relógio, sem anel nem
// dica (é para quem sabe); fecham com um toque fora do painel, como no operador.
const SETTINGS_HOLD_MS = 2000;
if (!OPERATOR) {
  const clock = document.querySelector('.clock');
  let hold = null;
  const cancel = () => { clearTimeout(hold); hold = null; };
  clock.addEventListener('pointerdown', () => {
    cancel();
    hold = setTimeout(() => { hold = null; toggleSettings(true); }, SETTINGS_HOLD_MS);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => clock.addEventListener(ev, cancel));
  clock.addEventListener('contextmenu', e => e.preventDefault());
}
window.addEventListener('pointerdown', (e) => {
  const p = document.getElementById('settings-panel');
  if (!p.hidden && !p.contains(e.target) && !e.target.closest('#settings-open')) toggleSettings(false);
});
[1, 2, 3].forEach(p => prepareSolids(floorGroups[p]));
prepareSolids(roofSlab);
prepareSolids(roofGroup);
applySettings();

// ---------------------------------------------------------------------------
// TEMPO NO 3D (modo ambiente): chuva, trovoada, neve, nevoeiro, nublado — segundo o IPMA.
// Pré-visualizar: ?wx=chuva|trovoada|neve|nevoeiro|nublado|sol (mostra também fora do modo ambiente)
// ---------------------------------------------------------------------------
const WX_ALIAS = { chuva: 'rain', trovoada: 'storm', neve: 'snow', nevoeiro: 'fog', nublado: 'cloud', sol: 'sun', limpo: 'sun' };
// simulação forçada: ?wx=… no endereço ou a escolha no configurador (⚙️ › Simulação do tempo)
const wxOverrideQs = WX_ALIAS[qs.get('wx')] || null;
const wxForced = () => wxOverrideQs || (settings?.wxSim && settings.wxSim !== 'auto' ? settings.wxSim : null);
function currentWx() {
  if (wxForced()) return wxForced();
  const t = weather?.days?.[0]?.type;
  return t != null ? wxKind(t) : 'sun';
}
// volume grande à volta da casa: a chuva enche a vista toda, não só o recorte da maquete
const WX_BOX = { x0: -50, x1: 50, y0: -6, y1: 30, z0: -45, z1: 50 };
var wxFx = null;          // { kind, rain?, snow?, saved }
// Chuva e neve caem na GPU: cada partícula tem posição base + velocidade e o vertex shader
// calcula a altura com o tempo (mod na altura da caixa). O CPU só atualiza um uniform por frame.
const WX_VS_COMMON = `
  uniform float uTime; uniform vec3 uMin; uniform vec3 uSize; uniform float uWind;
  attribute float aSpeed;
  varying float vFade;
  vec3 fall(vec3 p) {
    float y = mod(p.y - aSpeed * uTime - uMin.y, uSize.y) + uMin.y;
    float x = mod(p.x + uWind * uTime - uMin.x, uSize.x) + uMin.x;
    return vec3(x, y, p.z);
  }`;
function wxUniforms() {
  return {
    uTime: { value: 0 },
    uMin: { value: new THREE.Vector3(WX_BOX.x0, WX_BOX.y0, WX_BOX.z0) },
    uSize: { value: new THREE.Vector3(WX_BOX.x1 - WX_BOX.x0, WX_BOX.y1 - WX_BOX.y0, WX_BOX.z1 - WX_BOX.z0) },
    uWind: { value: 0 },
    uColor: { value: new THREE.Color(0xdbe4ee) },
    uOpacity: { value: 0.85 }
  };
}
function makeRain(n) {
  const pos = new Float32Array(n * 6);
  const top = new Float32Array(n * 2);
  const speed = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const x = THREE.MathUtils.randFloat(WX_BOX.x0, WX_BOX.x1);
    const y = THREE.MathUtils.randFloat(WX_BOX.y0, WX_BOX.y1);
    const z = THREE.MathUtils.randFloat(WX_BOX.z0, WX_BOX.z1);
    pos.set([x, y, z, x, y, z], i * 6);              // os dois vértices partem do mesmo ponto
    top.set([0, 1], i * 2);
    const v = THREE.MathUtils.randFloat(8.5, 12);
    speed.set([v, v], i * 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aTop', new THREE.BufferAttribute(top, 1));
  g.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  const u = wxUniforms();
  u.uWind.value = 0.8;
  const mat = new THREE.ShaderMaterial({
    uniforms: u, transparent: true, depthWrite: false,
    vertexShader: `${WX_VS_COMMON}
      attribute float aTop;
      void main() {
        vec3 p = fall(position);
        p += aTop * vec3(0.05, 0.42, 0.03);           // risco inclinado pelo vento
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vFade = 1.0 - smoothstep(80.0, 130.0, -mv.z);  // longe: dissolve no fundo
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying float vFade;
      void main() { gl_FragColor = vec4(uColor, uOpacity * vFade); }`
  });
  const m = new THREE.LineSegments(g, mat);
  m.frustumCulled = false;
  return m;
}
function makeSnow(n) {
  const pos = new Float32Array(n * 3);
  const speed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos.set([THREE.MathUtils.randFloat(WX_BOX.x0, WX_BOX.x1), THREE.MathUtils.randFloat(WX_BOX.y0, WX_BOX.y1), THREE.MathUtils.randFloat(WX_BOX.z0, WX_BOX.z1)], i * 3);
    speed[i] = THREE.MathUtils.randFloat(0.6, 1.2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  const u = wxUniforms();
  u.uColor.value.set(0xffffff);
  u.uOpacity.value = 0.9;
  u.uWind.value = 0.25;
  u.uPx = { value: renderer.getPixelRatio() };
  const mat = new THREE.ShaderMaterial({
    uniforms: u, transparent: true, depthWrite: false,
    vertexShader: `${WX_VS_COMMON}
      uniform float uPx;
      void main() {
        vec3 p = fall(position);
        p.x += sin(uTime * 0.9 + position.y * 3.0) * 0.35;   // flocos a balançar
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vFade = 1.0 - smoothstep(80.0, 130.0, -mv.z);
        gl_PointSize = max(2.0, 0.09 * 1100.0 * uPx / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying float vFade;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        gl_FragColor = vec4(uColor, uOpacity * vFade * smoothstep(0.5, 0.2, d));
      }`
  });
  const m = new THREE.Points(g, mat);
  m.frustumCulled = false;
  return m;
}
let mistTex = null;
function makeMist() {
  if (!mistTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,0.55)');
    gr.addColorStop(0.5, 'rgba(255,255,255,0.22)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    mistTex = new THREE.CanvasTexture(c);
  }
  const grp = new THREE.Group();
  const n = LOW ? 14 : 22;
  for (let i = 0; i < n; i++) {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: mistTex, color: 0xeee8e0, transparent: true, opacity: 0.75, depthWrite: false, fog: false }));
    const s = THREE.MathUtils.randFloat(9, 15);
    m.scale.set(s * 1.6, s * 0.55, 1);
    m.userData = { a: (i / n) * Math.PI * 2 + Math.random() * 0.3, r: THREE.MathUtils.randFloat(9, 14), y: THREE.MathUtils.randFloat(0.6, 2.2), dir: i % 2 ? 1 : -1 };
    grp.add(m);
  }
  return grp;
}
const WX_LIGHT = { sun: 1, cloud: 0.55, rain: 0.4, storm: 0.28, fog: 0.5, snow: 0.6 };
// escurece a luz conforme o tempo, guardando a da hora do dia para a repor
function dimForWeather(fx) {
  Object.assign(fx.saved, { sun: sunLight.intensity, hemi: hemiLight.intensity, env: scene.environmentIntensity });
  const f = WX_LIGHT[fx.kind] ?? 1;
  sunLight.intensity *= f;
  scene.environmentIntensity *= 0.6 + 0.4 * f;
  hemiLight.intensity *= 0.75 + 0.25 * f;
}
function startWeatherFx() {
  const kind = currentWx();
  // já está a correr: recriar custava um engasgo (milhares de gotas, shader recompilado, sombras)
  if (wxFx && wxFx.kind === kind) return;
  stopWeatherFx();
  const fx = { kind, saved: { fog: scene.fog }, flashAt: 0, flashUntil: 0 };
  dimForWeather(fx);
  if (kind === 'rain' || kind === 'storm') {
    fx.rain = makeRain(LOW ? 7000 : 12000);
    scene.add(fx.rain);
  }
  if (kind === 'snow') {
    fx.snow = makeSnow(LOW ? 5000 : 9000);
    scene.add(fx.snow);
  }
  // o nevoeiro começa depois da casa (relativo à distância da câmara): a maquete fica nítida e
  // só o fundo se perde; no nevoeiro há ainda bancos de neblina rasteira à volta da casa
  if (kind === 'fog') {
    scene.fog = new THREE.Fog(0xd6cfc6, 30, 70);
    fx.fogRange = [10, 34];
    fx.mist = makeMist();
    scene.add(fx.mist);
  } else if (kind === 'rain' || kind === 'storm') {
    scene.fog = new THREE.Fog(0x9aa0a6, 30, 90);
    fx.fogRange = [14, 60];
  }
  document.body.dataset.wx = kind;
  wxFx = fx;
  invalidateShadows();
}
function stopWeatherFx() {
  if (!wxFx) return;
  const fx = wxFx;
  wxFx = null;
  [fx.rain, fx.snow].forEach(o => { if (o) { scene.remove(o); o.geometry.dispose(); o.material.dispose(); } });
  if (fx.mist) { scene.remove(fx.mist); fx.mist.children.forEach(m => m.material.dispose()); }
  sunLight.intensity = fx.saved.sun;
  hemiLight.intensity = fx.saved.hemi;
  scene.environmentIntensity = fx.saved.env;
  scene.fog = fx.saved.fog;
  delete document.body.dataset.wx;
  invalidateShadows();
}
// devolve true enquanto há animação de tempo
function updateWeatherFx(dt, now) {
  const fx = wxFx;
  if (!fx) return false;
  [fx.rain, fx.snow].forEach(o => { if (o) o.material.uniforms.uTime.value = now / 1000; });
  if (fx.kind === 'storm') {                            // relâmpagos de vez em quando
    if (!fx.flashAt) fx.flashAt = now + 3000 + Math.random() * 6000;
    if (now > fx.flashAt) {
      fx.flashUntil = now + 90 + Math.random() * 120;
      fx.flashAt = now + 4000 + Math.random() * 7000;
    }
    hemiLight.intensity = fx.saved.hemi * (0.75 + 0.25 * WX_LIGHT.storm) * (now < fx.flashUntil ? 4 : 1);
  }
  if (fx.fogRange && scene.fog) {
    const d = camera.position.distanceTo(controls.target);
    scene.fog.near = d + fx.fogRange[0];
    scene.fog.far = d + fx.fogRange[1];
  }
  if (fx.mist) {                                       // neblina a derivar devagar
    fx.mist.children.forEach((m, i) => {
      const u = m.userData;
      const a = u.a + now * 0.00002 * u.dir;
      m.position.set(Math.cos(a) * u.r, u.y, 2.6 + Math.sin(a) * u.r * 1.4);
    });
  }
  return !!(fx.rain || fx.snow || fx.mist || fx.kind === 'storm');
}
if (wxForced() && qs.get('ambient') !== '1') startWeatherFx();   // pré-visualização fora do modo ambiente

// a luz do dia (de 5 em 5 min) repõe intensidades absolutas: volta a escurecer conforme o tempo
const _baseTimeOfDay = applyTimeOfDay;
applyTimeOfDay = function (hour) {
  _baseTimeOfDay(hour);
  const fx = wxFx;
  if (!fx) return;
  fx.saved.sun = sunLight.intensity;
  fx.saved.hemi = hemiLight.intensity;
  fx.saved.env = scene.environmentIntensity;
  const f = WX_LIGHT[fx.kind] ?? 1;
  sunLight.intensity *= f;
  scene.environmentIntensity *= 0.6 + 0.4 * f;
  hemiLight.intensity *= 0.75 + 0.25 * f;
};

// Permite abrir diretamente um piso: ?floor=1|2|3|all  e  ?roof=1
const params = qs;
initPhoneSheet();
updateFraming();
// vista de arranque: ?floor= (depuração), senão a última usada neste aparelho; sem nenhuma, a
// cobertura guardada nas definições pede a casa completa
const isView = v => ['1', '2', '3', 'all'].includes(v);
const savedView = (() => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } })();
const initialFloor = isView(params.get('floor')) ? params.get('floor') : isView(savedView) ? savedView : (settings.roof ? 'all' : '1');
// a abertura monta sempre a casa toda e só depois passa à vista de arranque (playIntro); com
// "reduzir movimento" no sistema os pisos da vista de arranque só pousam, sem a volta pela casa
const introOn = params.get('anim') !== '0' && !params.get('from') && params.get('ambient') !== '1';
const calmIntro = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
selectFloor(params.get('from') || (introOn && !calmIntro ? 'all' : initialFloor), { instant: true });
if (params.get('from') && params.get('to')) {
  selectFloor(params.get('to'));
  if (ANIM_FREEZE !== null) window.__tr.seek(ANIM_FREEZE);
}
const hourOverride = qs.get('hour');   // ?hour=21 para testar a iluminação noturna
const currentHour = () => hourOverride !== null ? Number(hourOverride) : new Date().getHours() + new Date().getMinutes() / 60;
applyTimeOfDay(currentHour());
setInterval(() => applyTimeOfDay(currentHour()), 5 * 60 * 1000);
// ?focus=<chave>: voa até ao aparelho logo que o estado do servidor chegue
if (params.get('focus')) {
  const k = params.get('focus');
  const tryFocus = (n = 0) => { if (state.devices[k]) focusDevice(k); else if (n < 40) setTimeout(() => tryFocus(n + 1), 500); };
  tryFocus();
}
if (params.get('stats')) setTimeout(() => console.log('[stats] frames@8s', renderer.info.render.frame), 8000);
if (params.get('stats')) setTimeout(() => console.log('[stats]', JSON.stringify(renderer.info.render), 'geom', renderer.info.memory.geometries, 'programs', renderer.info.programs.length), 3000);
if (params.get('stats')) setTimeout(() => {
  let lights = 0;
  let meshes = 0;
  scene.traverseVisible(o => { if (o.isPointLight && o.intensity > 0) lights++; if (o.isMesh) meshes++; });
  console.log('[eval]', JSON.stringify({
    calls: renderer.info.render.calls, tris: renderer.info.render.triangles,
    programs: renderer.info.programs.length, textures: renderer.info.memory.textures,
    geometries: renderer.info.memory.geometries, visibleMeshes: meshes, pointLights: lights,
    firstFrameMs: Math.round(window.__firstFrameMs || -1),
    buildMs: Math.round(window.__tBuild1 - window.__tBuild0), beforeBuildMs: Math.round(window.__tBuild0), dpr: currentDPR, low: LOW,
    jsHeapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null
  }));
}, 3500);
if (params.get('cam')) { const c = params.get('cam').split(',').map(Number); flyTo(c.slice(0, 3), c.slice(3, 6), true); }   // depuração: ?cam=x,y,z,tx,ty,tz
if (params.get('view') === 'top') flyTo([0, 26, -0.01], [0, 0, 0], true);   // planta (validação), jardim em cima como na planta
if (params.get('roof') === '1') window.toggleRoof();
// Abertura (só no arranque), "encaixe": cada piso chega de um lado diferente, desliza até ao
// sítio, cai os últimos 30 cm com um pequeno ressalto e trava com um "clack" (a junta acende a
// lima e a câmara dá um tremor curto); por fim a cobertura desce a rodar e trava também. Monta
// sempre a casa toda e, no fim, passa à última vista usada neste aparelho (`target`).
// Com "reduzir movimento" no sistema fica a cascata calma, já na vista de arranque.
const INTRO = { T: 900, slide: 0.62, step: 260, lead: 120, far: 6, drop: 0.9, hop: 0.22, joltFloor: 0.08, joltRoof: 0.12 };
// folga ao longo da abertura: aproxima-se até 30 cm, cai como um peso e dá um salto pequeno
function introGapEase(slide, drop) {
  const near = 1 - 0.3 / drop;                    // fração do caminho feita a deslizar
  return k => {
    if (k < slide) return near * EASE.slide(k / slide);
    const u = (k - slide) / (1 - slide);
    const fall = u < 0.55 ? (u / 0.55) ** 2 : 1 - INTRO.hop * Math.sin(Math.PI * (u - 0.55) / 0.45);
    return near + (1 - near) * fall;
  };
}
// Antes de a abertura arrancar, desenha uma vez cada passo por que ela passa (piso 1, 1+2,
// 1+2+3 com cobertura e juntas) para compilar já os shaders: o número de luzes muda à medida que
// os pisos aparecem e cada combinação nova pedia shaders a meio do movimento (~200 ms parado no
// 1.º frame, ~50 ms quando o piso 2 entrava). É o método do warmShaders (renderer.compileAsync
// compilava variantes que o desenho real não usa): o frame certo é reposto no mesmo ciclo, sem
// clarão, e o relógio da abertura só arranca no frame seguinte.
function precompileIntro(floors) {
  const vis = [1, 2, 3].map(p => floorGroups[p].visible);
  const roofVis = roofSlab.visible;
  const probes = [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide].map(side => new THREE.Mesh(new THREE.BoxGeometry(0.001, 0.001, 0.001), prepassMat(side)));
  probes.forEach(pr => { pr.position.set(0, -5, 0); pr.frustumCulled = false; });
  scene.add(...probes);
  floors.forEach((_, i) => {
    const last = i === floors.length - 1;
    [1, 2, 3].forEach(p => { floorGroups[p].visible = floors.slice(0, i + 1).includes(p); });
    roofSlab.visible = last && activeFloor === 'all';
    seams.forEach(r => { r.visible = last; });
    renderer.render(scene, camera);
  });
  scene.remove(...probes);
  probes.forEach(pr => pr.geometry.dispose());
  [1, 2, 3].forEach((p, i) => { floorGroups[p].visible = vis[i]; });
  roofSlab.visible = roofVis;
  applySeams();
  renderer.render(scene, camera);
}
function playIntro(target) {
  if (!introOn) return;
  document.body.classList.add('intro');
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('intro')));
  if (floorAnim) return;                           // ?focus= / ?roof=1 já puseram a casa a mexer
  const floors = [1, 2, 3].filter(p => roleOf(p, activeFloor) !== 'above');
  const tracks = [];
  const push = (obj, key, from, to, delay, dur, ease, end) => tracks.push({ obj, key, from, to, delay, dur, ease, end });
  if (calmIntro) {
    const units = floors.map(p => [fl[p], fl[p].alpha]);
    if (activeFloor === 'all') units.push([roofSt, 1]);
    units.forEach(([f, aTo], i) => {
      f.gap = 2.6;
      f.alpha = 0;
      push(f, 'gap', 2.6, 0, 160 + i * 150, 1000, EASE.land);
      push(f, 'alpha', 0, aTo, 160 + i * 150, 520, EASE.fade);
    });
  } else {
    // lados vistos da câmara: esquerda, direita e de trás (para longe de quem olha)
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    fwd.y = 0;
    fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const from = [right.clone().negate(), right, fwd];
    const turn = [0, -0.28, 0.28];                 // o piso 1 leva o jardim: chega sem rodar
    const { T, slide } = INTRO;
    const clack = (seam, delay, amp) => {
      push(seams[seam].userData.st, 'a', 0, 1, delay, 480, PULSE.flash, 0);
      const sh = { v: 0 };
      shakes.push(sh);
      push(sh, 'v', 0, amp, delay, 260, PULSE.jolt, 0);
    };
    const impact = d => d + T * (slide + (1 - slide) * 0.55);
    let d = INTRO.lead;
    floors.forEach((p, i) => {
      const f = fl[p];
      const off = from[i].clone().multiplyScalar(INTRO.far);
      const aTo = f.alpha;
      Object.assign(f, { gap: INTRO.drop, alpha: 0, dx: off.x, dz: off.z, ry: turn[i] });
      push(f, 'gap', INTRO.drop, 0, d, T, introGapEase(slide, INTRO.drop));
      push(f, 'dx', off.x, 0, d, T * slide, EASE.slide);
      push(f, 'dz', off.z, 0, d, T * slide, EASE.slide);
      if (turn[i]) push(f, 'ry', turn[i], 0, d, T * slide, EASE.slide);
      push(f, 'alpha', 0, aTo, d, 380, EASE.fade);
      clack(p - 1, impact(d), INTRO.joltFloor);
      d += INTRO.step;
    });
    if (activeFloor === 'all') {
      const g0 = GAP_ROOF + 0.6;
      Object.assign(roofSt, { gap: g0, alpha: 0, ry: Math.PI / 2 });
      push(roofSt, 'gap', g0, 0, d, T, introGapEase(slide, g0));
      push(roofSt, 'ry', Math.PI / 2, 0, d, T * slide, EASE.slide);
      push(roofSt, 'alpha', 0, 1, d, 380, EASE.fade);
      clack(3, impact(d), INTRO.joltRoof);
    }
  }
  const dur = tracks.reduce((m, tr) => Math.max(m, tr.delay + tr.dur), 0);
  layoutFloors();                                  // já no ponto de partida (escondidos) enquanto compila
  applySeams();
  const start = () => {
    if (introWait !== start) return;               // entretanto houve um toque ou mudou a vista
    introWait = null;
    // montada a casa, passa à vista de arranque. Não muda se entretanto alguém escolheu: um toque num
    // piso troca o floorAnim (isto já não corre), um dispositivo focado marca viewTakenOver; e
    // ?roof=1 / ?cam= / ?view= pedem a vista que já está
    const keep = params.get('roof') === '1' || params.get('cam') || params.get('view');
    const onDone = target !== activeFloor && !keep ? () => { if (!viewTakenOver) selectFloor(target); } : null;
    floorAnim = { tracks, t0: performance.now(), dur, mode: activeFloor, onDone };
    document.body.classList.add('floor-anim');
    if (ANIM_FREEZE !== null) window.__tr.seek(ANIM_FREEZE);   // ?animt=0.4 também congela a abertura
    requestRender();
  };
  introWait = start;
  precompileIntro(floors);
  requestAnimationFrame(start);
}
playIntro(initialFloor);

// Aquece em segundo plano os shaders de cada combinação de pisos visíveis. O número de luzes
// pontuais muda com os pisos à vista e cada combinação nova pedia shaders novos (direto ao ecrã
// e no frame de repouso com AO), o que dava um engasgo na primeira transição para cada vista no
// tablet. Cada combinação é desenhada uma vez e o frame certo é reposto no mesmo ciclo (sem flash).
async function warmShaders() {
  const lights = Object.values(sceneObjects).filter(o => o.light).map(o => o.light);
  const probes = [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide].map(side => new THREE.Mesh(new THREE.BoxGeometry(0.001, 0.001, 0.001), prepassMat(side)));
  probes.forEach(pr => { pr.position.set(0, -5, 0); pr.frustumCulled = false; });
  const combos = [[1], [2], [3], [1, 2], [2, 3], [1, 3], [1, 2, 3]];
  const lightModes = LOW ? [true, false] : [true];
  for (const lightsOn of lightModes) {
    for (const c of combos) {
      while (((floorAnim || fly) && clockFreeze === null) || controlsActive || ambient) await new Promise(r => setTimeout(r, 500));
      const vis = [1, 2, 3].map(p => floorGroups[p].visible);
      const lv = lights.map(l => l.visible);
      [1, 2, 3].forEach(p => { floorGroups[p].visible = c.includes(p); });
      lights.forEach(l => { l.visible = lightsOn; });
      scene.add(...probes);
      renderer.render(scene, camera);
      if (composer) composer.render();
      scene.remove(...probes);
      [1, 2, 3].forEach((p, i) => { floorGroups[p].visible = vis[i]; });
      lights.forEach((l, i) => { l.visible = lv[i]; });
      if (composer && currentDPR === DPR_FULL) composer.render();
      else renderer.render(scene, camera);
      await new Promise(r => setTimeout(r, 60));
    }
  }
  probes.forEach(pr => pr.geometry.dispose());
}
setTimeout(() => warmShaders().catch(e => console.warn('[warm] falhou', e)), 2600);
if (params.get('energy') === '1') openEnergy();
if (params.get('pets') === '1') openPets();
if (params.get('settings') === '1') toggleSettings(true);   // abrir já as definições             // abrir já o painel dos animais   // abrir já o painel de energia
if (params.get('ambient') === '1') { document.body.classList.add('no-anim'); enterAmbient(); }   // pré-visualizar o modo ambiente
syncBackend();
animate();

let lastPortrait = isPortrait();
window.addEventListener('resize', () => {
  updateFraming();
  if (isPortrait() !== lastPortrait) {   // rodou o tablet: reenquadra a vista atual
    lastPortrait = isPortrait();
    flyTo(VIEWS[activeFloor].pos, VIEWS[activeFloor].target);
  }
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (composer) composer.setSize(window.innerWidth, window.innerHeight);
  requestRender();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) requestRender(); });

// ---------------------------------------------------------------------------
// Tablet de parede: ecrã sempre ligado enquanto o dashboard está à vista (Wake Lock; volta a pedir
// quando o separador regressa ao primeiro plano)
// ---------------------------------------------------------------------------
let wakeLock = null;
async function keepAwake() {
  if (!('wakeLock' in navigator) || document.hidden || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* sem permissão (ex.: sem HTTPS fora de localhost) — o modo quiosque trata disso */ }
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('pointerdown', keepAwake, { once: true });
keepAwake();

// ---------------------------------------------------------------------------
// Ficha do aparelho: o que a SmartThings sabe dele (leituras) e controlos finos (nível da cortina,
// intensidade e temperatura da cor da luz, modos e comandos do aspirador). Atualiza-se com o SSE.
// ---------------------------------------------------------------------------
// só o que a etiqueta ainda não diz: sem leituras que repetem o estado
function sheetReadings(d) {
  const meta = deviceMetaBase(d).toLowerCase();
  return (d.st?.readings || []).filter(r => !(typeof r.value === 'string' && meta.includes(r.value.toLowerCase())));
}
const hasSheet = d => !!d?.st;                          // aparelhos da SmartThings: leituras e controlos
var sheetKey = null;   // var: updateAll pode correr antes de chegar aqui
var sheetSig = '';
var sheetDrag = false;                                // enquanto se arrasta um controlo, o SSE não o redesenha
var sheetAnchor = null;                               // ponto do aparelho no ecrã (vem do ciclo das etiquetas)
var sheetLink = null;
const fmtNum = v => (typeof v === 'number' ? v.toLocaleString('pt-PT', { maximumFractionDigits: 1 }) : v);
window.addEventListener('resize', () => { document.getElementById('dev-sheet')._sz = null; });
function openSheet(key) {
  sheetKey = key;
  sheetSig = '';
  document.getElementById('dev-sheet').hidden = false;
  closePets?.();
  renderSheet();
  requestRender();
}
window.domoSheet = key => openSheet(key);       // teste/atalho: abre a ficha de um aparelho
function closeSheet() {
  if (!sheetKey) return;
  sheetKey = null;
  document.getElementById('dev-sheet').hidden = true;
  if (sheetLink) { sheetLink.line.style.display = 'none'; sheetLink.dot.style.display = 'none'; }
  requestRender();
}
// a ficha fica presa ao aparelho no 3D, como a etiqueta que substitui (acima dele; abaixo se não couber)
function placeSheet() {
  const el = document.getElementById('dev-sheet');
  if (!sheetKey || el.hidden) return;
  if (!sheetLink) { sheetLink = labelLink({}); }
  let a = sheetAnchor;
  if (!a) {                                         // aparelho sem etiqueta: projeta o próprio objeto
    const o = sceneObjects[sheetKey];
    if (o?.mesh?.parent?.visible) {
      (o.pin || o.mesh).getWorldPosition(_lv).project(camera);
      if (_lv.z < 1 && Math.abs(_lv.x) < 1.05 && Math.abs(_lv.y) < 1.05) a = { x: (_lv.x * 0.5 + 0.5) * window.innerWidth, y: (-_lv.y * 0.5 + 0.5) * window.innerHeight };
    }
  }
  if (!el._sz) el._sz = [el.offsetWidth, el.offsetHeight];   // medido uma vez por conteúdo, não a cada frame
  const [sw, sh] = el._sz;
  const floorY = PHONE || ambient ? freeRect.b : freeRect.b - 30;   // topo do cartão de baixo
  let x;
  let y;
  if (a) {
    x = THREE.MathUtils.clamp(a.x - sw / 2, freeRect.l + 8, freeRect.r - sw - 8);
    y = a.y - sh - 46;
    if (y < freeRect.t + 8) y = a.y + 46;
    y = Math.min(y, floorY - sh - 8);
  } else {
    x = (freeRect.l + freeRect.r - sw) / 2;
    y = (freeRect.t + floorY - sh) / 2;
  }
  y = Math.max(y, freeRect.t + 8);
  el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  const show = !!a;
  sheetLink.line.style.display = show ? '' : 'none';
  sheetLink.dot.style.display = show ? '' : 'none';
  if (show) {
    const fromY = a.y >= y + sh ? y + sh : a.y <= y ? y : y + sh / 2;
    const fromX = THREE.MathUtils.clamp(a.x, x + 20, x + sw - 20);
    sheetLink.line.setAttribute('x1', fromX.toFixed(1)); sheetLink.line.setAttribute('y1', fromY.toFixed(1));
    sheetLink.line.setAttribute('x2', a.x.toFixed(1)); sheetLink.line.setAttribute('y2', a.y.toFixed(1));
    sheetLink.dot.setAttribute('cx', a.x.toFixed(1)); sheetLink.dot.setAttribute('cy', a.y.toFixed(1));
  }
}
// consumo e custo de hoje deste aparelho (só os que medem)
function paintSheetCost() {
  const el = document.getElementById('ds-cost');
  if (!el) return;
  const v = state.cost?.today?.devices?.[sheetKey];
  el.hidden = !(v?.kwh > 0.001);
  if (!el.hidden) el.innerHTML = `Hoje <b>${fmtKwh2(v.kwh)} kWh</b> · <b>${fmtEur(v.eur)}</b>`;
}
// os modos do Roborock vêm combinados ("Auto, Vacuum and Mop"): mostram-se como duas escolhas, potência e função
const MODE_SHORT = { 'só aspirar': 'Aspirar', 'só lavar': 'Lavar', 'aspirar e lavar': 'Ambos' };
function splitModes(c) {
  if (c.kind !== 'select' || c.cap !== 'mode' || !c.options.every(([o, l]) => o.split(', ').length === 2 && String(l).split(' · ').length === 2)) return null;
  return ['Potência', 'Função'].map((label, part) => ({ label, options: [...new Map(c.options.map(([o, l]) => [o.split(', ')[part], l.split(' · ')[part]]))] }));
}

function renderSheet() {
  if (!sheetKey) return;
  const d = state.devices[sheetKey];
  if (!d || !hasSheet(d)) return closeSheet();
  paintSheetCost();
  document.getElementById('dev-sheet').classList.toggle('busy', sheetSending.has(sheetKey));
  // só depois de enviado é que uma leitura igual confirma (antes disso pode ser a leitura antiga)
  d.st.controls.forEach(c => { const w = wanted(sheetKey, c.cap); if (w?.sent && w.value === c.value) dropWant(sheetKey, c.cap); });
  const sig = JSON.stringify([d.st, d.offline, d.state, d.st.controls.map(c => wanted(sheetKey, c.cap)?.value)]);
  if (sig === sheetSig || sheetDrag) return;
  sheetSig = sig;
  document.getElementById('ds-ic').setAttribute('href', `#${deviceIcon(sheetKey, d)}`);
  document.getElementById('ds-name').textContent = d.name;
  document.getElementById('ds-sub').textContent = deviceMetaBase(d);
  const reads = sheetReadings(d).map(r => `<span class="ds-chip">${esc(r.label)} <b>${esc(fmtNum(r.value))}${r.unit ? ` ${esc(r.unit)}` : ''}</b></span>`).join('');
  const ctl = d.st.controls.map((c, i) => {
    const split = splitModes(c);
    if (split) return split.map((row, part) => `<div class="ds-ctl"><div class="ds-ctl-head"><span>${row.label}</span></div><div class="ds-modes">${row.options.map(([o, l]) => `<button data-i="${i}" data-part="${part}" data-mode="${esc(o)}" class="${o === String(wanted(sheetKey, c.cap)?.value ?? c.value).split(', ')[part] ? 'on' : ''}">${esc(MODE_SHORT[l] ?? l)}</button>`).join('')}</div></div>`).join('');
    if (c.kind === 'slider') {
      return `<div class="ds-ctl"><div class="ds-ctl-head"><span>${esc(c.label)}</span><b data-out="${i}">${esc(fmtNum(wanted(sheetKey, c.cap)?.value ?? c.value))} ${esc(c.unit)}</b></div>
        <input type="range" class="${c.cap === 'colorTemperature' ? 'ct' : ''}" data-i="${i}" min="${c.min}" max="${c.max}" step="${c.step}" value="${wanted(sheetKey, c.cap)?.value ?? c.value}"></div>`;
    }
    if (c.kind === 'buttons') return `<div class="ds-ctl"><div class="ds-ctl-head"><span>${esc(c.label)}</span></div><div class="ds-seg">${c.options.map(([o, l]) => `<button data-i="${i}" data-cmd="${esc(o)}">${esc(l)}</button>`).join('')}</div></div>`;
    return `<div class="ds-ctl"><div class="ds-ctl-head"><span>${esc(c.label)}</span><b>${esc(c.valueLabel ?? c.value ?? '—')}</b></div><div class="ds-modes">${c.options.map(([o, l]) => `<button data-i="${i}" data-val="${esc(o)}" class="${o === c.value ? 'on' : ''}">${esc(l)}</button>`).join('')}</div></div>`;
  }).join('');
  const off = d.offline && d.st.controls.length ? '<p class="ds-note">Sem ligação — os controlos ficam ativos quando voltar a ligar.</p>' : '';
  const body = document.getElementById('ds-body');
  body.innerHTML = `${reads ? `<div class="ds-chips">${reads}</div>` : ''}${off}${ctl ? `<div class="${d.offline ? 'ds-disabled' : ''}">${ctl}</div>` : ''}<p class="ds-cost" id="ds-cost" hidden></p>`;
  paintSheetCost();
  body.querySelectorAll('input[type=range]').forEach(inp => {
    const c = d.st.controls[inp.dataset.i];
    const out = body.querySelector(`[data-out="${inp.dataset.i}"]`);
    inp.addEventListener('pointerdown', () => { sheetDrag = true; });
    inp.addEventListener('input', () => { out.textContent = `${fmtNum(Number(inp.value))} ${c.unit}`; });
    inp.addEventListener('change', () => { sheetDrag = false; choose(sheetKey, c, Number(inp.value)); });
  });
  body.querySelectorAll('button[data-cmd]').forEach(b => b.addEventListener('click', () => sendSheet(d.st.controls[b.dataset.i].cap, b.dataset.cmd)));
  document.getElementById('dev-sheet')._sz = null;
  placeSheet();
  body.querySelectorAll('button[data-mode]').forEach(b => b.addEventListener('click', () => {
    const key = sheetKey;
    const c = d.st.controls[b.dataset.i];
    const want = String(wanted(key, c.cap)?.value ?? c.value).split(', ');
    want[b.dataset.part] = b.dataset.mode;
    // o aparelho só aceita combinações que anuncia: se esta não existir, fica a parte tocada com a primeira que a tenha
    const all = c.options.map(([o]) => o);
    const value = all.includes(want.join(', ')) ? want.join(', ') : all.find(o => o.split(', ')[b.dataset.part] === b.dataset.mode);
    body.querySelectorAll(`button[data-mode][data-i="${b.dataset.i}"]`).forEach(x => x.classList.toggle('on', x.dataset.mode === value.split(', ')[x.dataset.part]));
    choose(key, c, value, 600);                   // espera um instante: quem muda as duas filas envia um só comando
  }));
  body.querySelectorAll('button[data-val]').forEach(b => b.addEventListener('click', () => {
    const c = d.st.controls[b.dataset.i];
    body.querySelectorAll(`button[data-i="${b.dataset.i}"]`).forEach(x => x.classList.toggle('on', x === b));
    sendSheet(c.cap, c.cmd, b.dataset.val);
  }));
}
const sheetSending = new Set();                   // fichas com um comando em curso
const sheetWant = new Map();                      // 'aparelho|controlo' -> { value, sent, timer }: escolhido e por confirmar
const wanted = (key, cap) => sheetWant.get(`${key}|${cap}`);
function dropWant(key, cap) { clearTimeout(wanted(key, cap)?.timer); sheetWant.delete(`${key}|${cap}`); }
function repaintSheet(key) { sheetSig = ''; if (sheetKey === key) renderSheet(); }
function choose(key, c, value, delay = 0) {
  dropWant(key, c.cap);
  const w = { value, sent: false };
  sheetWant.set(`${key}|${c.cap}`, w);
  w.timer = setTimeout(async () => {
    const ok = await sendSheet(c.cap, c.cmd, value, key);
    if (wanted(key, c.cap) !== w) return;          // entretanto escolheu-se outra coisa
    if (!ok) { dropWant(key, c.cap); return repaintSheet(key); }
    w.sent = true;
    w.timer = setTimeout(() => {
      dropWant(key, c.cap);
      const d = state.devices[key];
      const now = d?.st?.controls.find(x => x.cap === c.cap);
      if (now && now.value !== value) toast(`${d.name}: o aparelho indica ${now.valueLabel ?? `${now.value} ${now.unit || ''}`.trim()}`, 'i-wifi');
      repaintSheet(key);
    }, SETTLE_MS);
    repaintSheet(key);
  }, delay);
}
async function sendSheet(capability, command, value, key = sheetKey) {
  const fail = msg => { toast(msg, 'i-wifi', true); sheetSig = ''; };   // o que ficou aceso sem ser enviado é repintado
  if (!key) return false;
  if (!backendOnline) { fail('Sem ligação ao servidor'); renderSheet(); return false; }
  sheetSending.add(key);
  if (sheetKey === key) renderSheet();
  let ok = false;
  try {
    const r = await fetch(`/api/device/${key}/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ capability, command, value }) });
    ok = r.ok;
    if (!ok) {
      const j = await r.json().catch(() => ({}));
      fail(`${state.devices[key]?.name}: ${j.detail || j.error || 'o comando falhou'}`);
    }
  } catch { fail('Sem ligação ao servidor'); }
  sheetSending.delete(key);
  if (sheetKey) renderSheet();
  return ok;
}
document.getElementById('ds-close').addEventListener('click', closeSheet);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
document.querySelectorAll('.floor-btn').forEach(b => b.addEventListener('click', closeSheet));
