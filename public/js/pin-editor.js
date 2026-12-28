// Editor de posições (?posicionar, embutido no /admin → Posições): arrastar o marcador de cada aparelho
// no 3D. Grava o mesmo "pino" (/api/pin) que o tablet já usa para a etiqueta e a câmara.
// A peça do aparelho vai com o marcador (e roda); paredes, vãos e mobília não se mexem.

const FLOORS = [['1', 'R/C'], ['2', 'Piso 2'], ['3', 'Piso 3']];
const BOUNDS = { x: [-3.2, 3.2], y: [0, 3], z: [-7.6, 12.6] };   // metros, dentro da casa e do jardim
const PANEL = 320;
const clamp = (v, [a, b]) => Math.min(b, Math.max(a, v));
const round = v => Math.round(v * 100) / 100;

export function startPinEditor(ctx) {
  const { THREE, camera, renderer, controls, floorGroups, sceneObjects, esc } = ctx;
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const v = new THREE.Vector3();
  const undo = [];
  const handles = new Map();                       // key -> elemento
  let selected = null;
  let drag = null;                                 // { key, floor, pos, moved, fromList }
  let top = true;
  let filter = '';

  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = './css/pin-editor.css';
  document.head.appendChild(css);
  document.body.classList.add('pin-editing');

  const layer = document.createElement('div');
  layer.id = 'pin-handles';
  const panel = document.createElement('aside');
  panel.id = 'pin-editor';
  panel.innerHTML = `
    <header><b>Posições</b><span id="pe-status" role="status"></span></header>
    <div class="pe-seg" id="pe-floors">${FLOORS.map(([f, t]) => `<button data-floor="${f}">${t}</button>`).join('')}</div>
    <div class="pe-row"><button id="pe-view"></button><button id="pe-undo" disabled>↶ Anular</button></div>
    <input id="pe-search" type="search" placeholder="Procurar aparelho…" autocomplete="off">
    <div id="pe-list"></div>
    <div id="pe-card" hidden>
      <b id="pe-name"></b>
      <label>Altura <output id="pe-h-out"></output><input id="pe-h" type="range" min="0" max="3" step="0.05"></label>
      <div class="pe-row"><span>Rodar <output id="pe-ry"></output></span><button data-turn="15">⟲ 15°</button><button data-turn="-15">⟳ 15°</button><button data-turn="90">90°</button></div>
      <div class="pe-row"><span>Passar para</span>${FLOORS.map(([f, t]) => `<button data-move="${f}">${t}</button>`).join('')}</div>
      <div class="pe-row"><button id="pe-reset">Repor posição original</button></div>
    </div>
    <p class="pe-hint">Arrasta um marcador, ou um nome da lista para a casa. Setas: ajuste fino. R: rodar. Paredes e mobília não se mexem.</p>`;
  document.body.append(layer, panel);
  layer.addEventListener('wheel', e => { e.preventDefault(); renderer.domElement.dispatchEvent(new WheelEvent('wheel', e)); }, { passive: false });
  const $ = s => panel.querySelector(s);

  const devices = () => ctx.getState().allDevices || ctx.getState().devices;
  const floorOf = d => String(d.pin?.floor ?? d.floor);
  const placed = k => !!(devices()[k]?.pin || sceneObjects[k]);
  const movable = d => ['1', '2', '3'].includes(floorOf(d));   // a cobertura não aceita pinos

  // posição atual no referencial do piso
  function localPos(k) {
    const d = devices()[k];
    if (drag && drag.key === k && drag.pos) return drag.pos;
    if (d.pin) return { x: d.pin.x, y: d.pin.y, z: d.pin.z };
    const o = sceneObjects[k];
    if (!o) return null;
    if (o.home) return { x: o.home.x, y: o.home.y, z: o.home.z };   // sítio de origem (o estore mexe-se ao abrir)
    const fg = floorGroups[Number(floorOf(d))];
    if (!fg) return null;
    o.mesh.getWorldPosition(v);
    fg.worldToLocal(v);
    return { x: v.x, y: v.y, z: v.z };
  }
  const rotationOf = k => devices()[k]?.pin?.ry || 0;
  // a peça acompanha o que está a ser feito (arrasto, altura, setas)
  const preview = () => { if (drag?.pos) ctx.preview(drag.key, { floor: drag.floor, ...drag.pos, ry: rotationOf(drag.key) }); };

  // ponto do ecrã → plano horizontal à altura y do piso
  function pointToFloor(e, floor, y) {
    const fg = floorGroups[Number(floor)];
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    fg.updateWorldMatrix(true, false);
    plane.constant = -fg.localToWorld(v.set(0, y, 0)).y;
    const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return null;
    fg.worldToLocal(hit);
    return { x: clamp(hit.x, BOUNDS.x), y, z: clamp(hit.z, BOUNDS.z) };
  }

  function status(text, error = false) {
    const el = $('#pe-status');
    el.textContent = text;
    el.classList.toggle('error', error);
  }

  // grava (pos) ou repõe (null); o estado local muda já, e volta atrás se o servidor recusar
  async function save(key, floor, pos, { remember = true, ry } = {}) {
    const d = devices()[key];
    const prev = d.pin ? { ...d.pin } : null;
    const prevFloor = d.floor;
    const pin = pos ? { floor: String(floor), x: round(pos.x), y: round(pos.y), z: round(pos.z), ry: ry ?? prev?.ry ?? 0 } : null;
    const set = (p, f) => { const cur = devices()[key]; cur.pin = p; cur.floor = f; ctx.refresh(); };
    set(pin, pin ? pin.floor : (d.floorCfg ?? prevFloor));
    status('A guardar…');
    try {
      const r = await fetch('/api/pin', { signal: AbortSignal.timeout(8000), method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pin ? { key, ...pin } : { key, clear: true }) });
      if (!r.ok) throw new Error(String(r.status));
      if (remember) { undo.push({ key, prev }); $('#pe-undo').disabled = false; }
      status('Guardado ✓');
      return true;
    } catch {
      set(prev, prevFloor);
      status('Não foi possível guardar', true);
      return false;
    }
  }

  function select(key) {
    selected = key;
    refresh();
  }

  function showFloor(floor) {
    ctx.selectFloor(floor);
    frame();
  }

  // vista de cima (casa deitada, para aproveitar o ecrã largo) ou a maquete em perspetiva
  function frame() {
    const f = Number(ctx.getFloor()) || 1;
    const base = floorGroups[f].userData.baseY ?? (f - 1) * 3.1;
    if (top) ctx.flyTo([-0.05, base + 23, 1.6], [0, base + 0.5, 1.6]);
    else ctx.flyTo(ctx.views[f].pos, ctx.views[f].target);
    $('#pe-view').textContent = top ? 'Ver em 3D' : 'Ver de cima';
  }

  function makeHandle(key) {
    const el = document.createElement('button');
    el.className = 'pe-handle';
    el.dataset.key = key;
    el.addEventListener('pointerdown', e => startDrag(e, key, false));
    el.addEventListener('click', e => { if (e.detail === 0) select(key); });
    layer.appendChild(el);
    handles.set(key, el);
    return el;
  }

  // chamado depois de cada frame desenhado e durante o arrasto
  function position() {
    const floor = ctx.getFloor();
    const r = renderer.domElement.getBoundingClientRect();
    handles.forEach((el, key) => {
      const d = devices()[key];
      const dragging = drag?.key === key && drag.pos;
      const fl = dragging ? drag.floor : d && floorOf(d);
      const p = d && fl === floor && localPos(key);
      el.hidden = !p;
      if (!p) return;
      const fg = floorGroups[Number(fl)];
      fg.localToWorld(v.set(p.x, p.y, p.z)).project(camera);
      el.style.transform = `translate(${r.left + (v.x + 1) / 2 * r.width}px, ${r.top + (1 - v.y) / 2 * r.height}px)`;
    });
  }

  function refresh() {
    const all = devices();
    const floor = ctx.getFloor();
    const list = Object.entries(all).filter(([, d]) => movable(d) || !d.pin && d.floor !== 'roof')
      .sort((a, b) => a[1].name.localeCompare(b[1].name, 'pt'));
    handles.forEach((el, k) => { if (!all[k] || !placed(k)) { el.remove(); handles.delete(k); } });
    list.forEach(([k, d]) => {
      if (!placed(k)) return;
      const el = handles.get(k) || makeHandle(k);
      el.innerHTML = `<span class="pe-dot"><svg><use href="#${ctx.icon(k, d)}"/></svg></span><span class="pe-label">${esc(d.short || d.name)}</span>`;
      el.setAttribute('aria-label', `${d.name}: arrastar para mudar de sítio`);
      el.classList.toggle('sel', k === selected);
      el.classList.toggle('planned', !!d.planned);
    });
    if (!drag) {                                   // não refazer a lista a meio de um arrasto
      const q = filter.trim().toLowerCase();
      const row = ([k, d]) => `<button class="pe-item${k === selected ? ' sel' : ''}" data-key="${esc(k)}">
        <svg><use href="#${ctx.icon(k, d)}"/></svg><span><b>${esc(d.name)}</b><small>${esc(d.room || '')}${d.planned ? '' : ' · ligado'}</small></span>${d.pin ? '<i>movido</i>' : ''}</button>`;
      const match = list.filter(([, d]) => !q || `${d.name} ${d.room}`.toLowerCase().includes(q));
      const here = match.filter(([k, d]) => placed(k) && floorOf(d) === floor);
      const loose = match.filter(([k]) => !placed(k));
      const other = match.filter(([k, d]) => placed(k) && floorOf(d) !== floor);
      const group = (t, a) => a.length ? `<h4>${t} <span>${a.length}</span></h4>${a.map(row).join('')}` : '';
      const top0 = $('#pe-list').scrollTop;
      $('#pe-list').innerHTML = group('Neste piso', here) + group('Sem sítio no 3D', loose) + group('Noutros pisos', other) || '<p class="pe-hint">Nada encontrado.</p>';
      $('#pe-list').scrollTop = top0;
    }
    panel.querySelectorAll('[data-floor]').forEach(b => b.classList.toggle('active', b.dataset.floor === floor));
    const d = selected && all[selected];
    $('#pe-card').hidden = !d || !placed(selected);
    if (!$('#pe-card').hidden) {
      const p = localPos(selected);
      $('#pe-name').textContent = d.name;
      $('#pe-h').value = p?.y ?? 1;
      $('#pe-h-out').textContent = `${(p?.y ?? 1).toFixed(2)} m`;
      $('#pe-ry').textContent = `${rotationOf(selected)}°`;
      $('#pe-reset').disabled = !d.pin;
      panel.querySelectorAll('[data-move]').forEach(b => { b.disabled = b.dataset.move === floorOf(d); });
    }
    position();
  }

  // ---- arrastar (marcador ou linha da lista) ----
  function startDrag(e, key, fromList) {
    if (!e.isPrimary || e.button > 0) return;
    flushNudge();
    if (drag) return;
    const d = devices()[key];
    const here = placed(key) && floorOf(d) === ctx.getFloor();
    const start = here ? localPos(key) : null;
    drag = { key, floor: ctx.getFloor(), y: start?.y ?? (placed(key) ? localPos(key)?.y : null) ?? ctx.pieceHeight(d.type), pos: null, moved: false, fromList, x0: e.clientX, y0: e.clientY, id: e.pointerId, el: e.currentTarget };
    // o ponto agarrado fica debaixo do dedo (sem salto para o centro)
    const under = start && pointToFloor(e, drag.floor, drag.y);
    drag.off = under ? { x: start.x - under.x, z: start.z - under.z } : { x: 0, z: 0 };
    if (!fromList) { e.preventDefault(); e.currentTarget.focus({ preventScroll: true }); controls.enabled = false; }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
    drag.moved = true;
    const overPanel = panel.contains(document.elementFromPoint(e.clientX, e.clientY));
    const p = !overPanel && pointToFloor(e, drag.floor, drag.y);
    const had = drag.pos;
    drag.pos = p ? { x: clamp(p.x + drag.off.x, BOUNDS.x), y: drag.y, z: clamp(p.z + drag.off.z, BOUNDS.z) } : null;
    if (drag.pos) {
      const h = handles.get(drag.key) || makeHandle(drag.key);
      if (!h.innerHTML) { const d = devices()[drag.key]; h.innerHTML = `<span class="pe-dot"><svg><use href="#${ctx.icon(drag.key, d)}"/></svg></span><span class="pe-label">${esc(d.short || d.name)}</span>`; }
      h.classList.add('dragging');
    }
    if (drag.pos) preview();
    else if (had) ctx.refresh();                   // saiu da casa: a peça volta ao sítio
    position();                                    // mexe já o marcador: não espera por um frame 3D
  }
  function endDrag() {
    const done = drag;
    drag = null;
    controls.enabled = true;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    handles.get(done.key)?.classList.remove('dragging');
    return done;
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const done = endDrag();
    selected = done.key;
    if (done.moved && done.pos) save(done.key, done.floor, done.pos);
    else if (!done.fromList || done.moved) ctx.refresh();           // na lista, o click a seguir trata (refazer já matava-o)
  }
  function onCancel() { if (drag) { endDrag(); ctx.refresh(); } }

  // ---- painel ----
  $('#pe-floors').addEventListener('click', e => { const b = e.target.closest('[data-floor]'); if (b) showFloor(b.dataset.floor); });
  $('#pe-view').onclick = () => { top = !top; frame(); };
  $('#pe-search').addEventListener('input', e => { filter = e.target.value; refresh(); });
  $('#pe-list').addEventListener('pointerdown', e => {
    const b = e.target.closest('.pe-item');
    if (b && e.pointerType === 'mouse') startDrag(e, b.dataset.key, true);   // no toque a lista tem de fazer scroll: toca-se no nome e arrasta-se o marcador
  });
  $('#pe-list').addEventListener('click', e => {
    const b = e.target.closest('.pe-item');
    if (!b) return;
    const k = b.dataset.key;
    const d = devices()[k];
    selected = k;
    if (placed(k) && movable(d) && floorOf(d) !== ctx.getFloor()) showFloor(floorOf(d));
    else if (!placed(k)) {                          // sem sítio: aparece no meio do piso, pronto a arrastar
      save(k, ctx.getFloor(), { x: 0, y: ctx.pieceHeight(d.type), z: 0 });
    }
    refresh();
  });
  $('#pe-h').addEventListener('input', e => {
    const p = localPos(selected);
    if (!p || (drag && !drag.slider)) return;
    drag = { slider: true, key: selected, floor: floorOf(devices()[selected]), pos: { ...p, y: Number(e.target.value) } };
    $('#pe-h-out').textContent = `${drag.pos.y.toFixed(2)} m`;
    preview();
    position();
  });
  const sliderDone = () => {
    if (!drag?.slider) return;
    const done = drag;
    drag = null;
    save(done.key, done.floor, done.pos);
  };
  ['change', 'pointerup', 'pointercancel', 'blur'].forEach(t => $('#pe-h').addEventListener(t, sliderDone));
  panel.querySelector('#pe-card').addEventListener('click', e => {
    const move = e.target.closest('[data-move]');
    if (move && selected) {
      const p = localPos(selected);
      save(selected, move.dataset.move, p).then(ok => ok && showFloor(move.dataset.move));
    }
  });
  function turn(deg) {
    if (!selected || drag) return;
    const d = devices()[selected];
    const p = localPos(selected);
    if (p && movable(d)) save(selected, floorOf(d), p, { ry: (((rotationOf(selected) + deg) % 360) + 360) % 360 });
  }
  panel.querySelector('#pe-card').addEventListener('click', e => {
    const b = e.target.closest('[data-turn]');
    if (b) turn(Number(b.dataset.turn));
  });
  $('#pe-reset').onclick = () => { if (selected) save(selected, null, null); };
  async function undoLast() {
    const last = undo.pop();
    $('#pe-undo').disabled = !undo.length;
    if (!last) return;
    selected = last.key;
    const ok = await save(last.key, last.prev?.floor, last.prev, { remember: false, ry: last.prev?.ry || 0 });
    if (!ok) { undo.push(last); $('#pe-undo').disabled = false; }
    else if (last.prev && last.prev.floor !== ctx.getFloor()) showFloor(last.prev.floor);
  }
  $('#pe-undo').onclick = undoLast;

  let nudge = null;
  function flushNudge() {
    if (!drag?.nudge) return;
    clearTimeout(nudge);
    const done = drag;
    drag = null;
    save(done.key, done.floor, done.pos);
  }
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drag) { clearTimeout(nudge); endDrag(); ctx.refresh(); return; }
    if (/INPUT/.test(e.target.tagName)) return;     // Ctrl+Z e setas na pesquisa são do texto
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undoLast(); return; }
    if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) { turn(e.shiftKey ? -15 : 15); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!dir || !selected || !placed(selected) || (drag && !drag.nudge)) return;
    if (drag?.nudge && drag.key !== selected) flushNudge();
    e.preventDefault();
    const d = devices()[selected];
    if (floorOf(d) !== ctx.getFloor()) return;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).setY(0).normalize();
    const fwd = new THREE.Vector3(right.z, 0, -right.x);          // "para cima" no ecrã, sobre o chão
    if (fwd.dot(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).setY(0)) < 0) fwd.negate();
    const step = e.shiftKey ? 0.5 : 0.1;
    const p = drag?.pos || localPos(selected);
    const pos = { x: clamp(p.x + (right.x * dir[0] + fwd.x * dir[1]) * step, BOUNDS.x), y: p.y, z: clamp(p.z + (right.z * dir[0] + fwd.z * dir[1]) * step, BOUNDS.z) };
    drag = { nudge: true, key: selected, floor: floorOf(d), pos }; // várias teclas seguidas = uma só gravação
    preview();
    position();
    clearTimeout(nudge);
    nudge = setTimeout(flushNudge, 500);
  });

  // a casa fica centrada no espaço que o painel deixa livre
  function offset() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w > 760) camera.setViewOffset(w, h, PANEL / 2, 0, w, h);
    else camera.setViewOffset(w, h, 0, h * 0.2, w, h);
    // em janelas estreitas afasta, para a casa (deitada) caber ao lado do painel
    camera.zoom = Math.min(1, (w > 760 ? (w - PANEL) / h : w / h) / 1.35);
    camera.updateProjectionMatrix();
    ctx.requestRender();
  }
  window.addEventListener('resize', offset);
  offset();
  showFloor('1');

  return { refresh, position, activeKey: () => (drag?.pos ? drag.key : null) };
}
