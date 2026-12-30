// Tipsy Tower 3D view: three.js rendering, touch controls, and the puller-side physics loop.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { TowerSim, DIM, NBLOCKS, layerOf, slotPose } from './tower-sim.js';

let rapierReady = null;
const initRapier = () => rapierReady || (rapierReady = RAPIER.init());

function woodTex(seed) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d');
  const hues = [[196, 142, 84], [184, 128, 72], [206, 156, 98], [172, 118, 66]], b = hues[seed % 4];
  x.fillStyle = `rgb(${b[0]},${b[1]},${b[2]})`; x.fillRect(0, 0, 256, 64);
  let r = seed * 9301 + 49297; const rn = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < 46; i++) { const y = rn() * 64, a = 0.05 + rn() * 0.16; x.strokeStyle = `rgba(${70 + rn() * 30 | 0},${40 + rn() * 20 | 0},20,${a})`; x.lineWidth = 0.6 + rn() * 1.6;
    x.beginPath(); x.moveTo(0, y); for (let k = 1; k <= 8; k++) x.lineTo(k * 32, y + Math.sin(k + rn() * 3) * 1.6); x.stroke(); }
  for (let i = 0; i < 2; i++) { const cx = rn() * 256, cy = 10 + rn() * 44; x.strokeStyle = 'rgba(80,45,20,.22)'; for (let k = 1; k < 5; k++) { x.lineWidth = 0.8; x.beginPath(); x.ellipse(cx, cy, 6 * k, 1.6 * k, 0, 0, 7); x.stroke(); } }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

export async function createTowerView(container, cb) {
  await initRapier();
  const L = DIM.L, W = DIM.W, H = DIM.H;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  const cv = renderer.domElement; cv.style.cssText = 'width:100%;height:100%;display:block;touch-action:none;outline:none'; container.appendChild(cv);
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(38, 1, 0.1, 60);
  scene.add(new THREE.HemisphereLight(0xfff0d8, 0x2a1a0c, 0.85));
  const sun = new THREE.DirectionalLight(0xffe2b8, 2.1); sun.position.set(3.2, 7, 2.4); sun.castShadow = true; sun.shadow.mapSize.set(1536, 1536);
  Object.assign(sun.shadow.camera, { left: -3.4, right: 3.4, top: 4, bottom: -2.5, near: 1, far: 20 }); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.01; scene.add(sun);
  const rim = new THREE.PointLight(0xff8a2c, 16, 12, 1.6); rim.position.set(-3, 2.4, -2.6); scene.add(rim);
  const rim2 = new THREE.PointLight(0xff5a1a, 7, 10, 2); rim2.position.set(2.6, 1.1, 2.8); scene.add(rim2);
  // table
  const tTex = woodTex(2); tTex.wrapS = tTex.wrapT = THREE.RepeatWrapping; tTex.repeat.set(10, 5);
  const table = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.6, 0.16, 64), new THREE.MeshStandardMaterial({ map: tTex, color: 0x8a5a33, roughness: 0.75 }));
  table.position.y = -0.08; table.receiveShadow = true; scene.add(table);
  const felt = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 0.012, 48), new THREE.MeshStandardMaterial({ color: 0x3a1c08, roughness: 1 }));
  felt.position.y = 0.006; felt.receiveShadow = true; scene.add(felt);
  const glowRing = new THREE.Mesh(new THREE.RingGeometry(1.14, 1.22, 64), new THREE.MeshBasicMaterial({ color: 0xff8a1f, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
  glowRing.rotation.x = -Math.PI / 2; glowRing.position.y = 0.013; scene.add(glowRing);
  // blocks
  const texs = [0, 1, 2, 3].map(woodTex), geo = new THREE.BoxGeometry(L, H, W), meshes = [];
  const mats = texs.map(t => new THREE.MeshStandardMaterial({ map: t, roughness: 0.62, metalness: 0 }));
  for (let i = 0; i < NBLOCKS; i++) {
    const m = new THREE.Mesh(geo, mats[i % 4].clone()); m.castShadow = true; m.receiveShadow = true; m.userData.id = i; scene.add(m); meshes.push(m);
    const sp = slotPose(Math.floor(i / 3), i % 3); m.position.set(...sp.p); m.rotation.y = sp.yaw;
  }
  const cur = meshes.map(m => ({ p: m.position.clone(), q: m.quaternion.clone() })), tgt = meshes.map(m => ({ p: m.position.clone(), q: m.quaternion.clone() }));
  // camera orbit
  const o = { th: 0.7, ph: 1.12, r: 6.3, y: 1.35 }, tmp = new THREE.Vector3();
  function placeCam() { cam.position.set(o.r * Math.sin(o.ph) * Math.sin(o.th), o.y + o.r * Math.cos(o.ph), o.r * Math.sin(o.ph) * Math.cos(o.th)); cam.lookAt(0, o.y, 0); }
  function resize() { const w = container.clientWidth || 300, h = container.clientHeight || 300; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); placeCam(); }
  const ro = new ResizeObserver(resize); ro.observe(container); resize();

  const v = { mode: 'watch', sim: null, sel: null, canPlay: false, over: false, base: null, grab: null, carry: null, settle: null, fallT: 0, fallDone: false, shake: 0, st: null, poses: null, fallKey: null, destroyed: false, lastCheck: 0, pullHint: 0 };
  const poseList = () => v.sim ? v.sim.snapshot() : (v.poses || null);
  function layoutOf(arr) { const lay = [], cnt = {}; let top = 0; for (let i = 0; i < NBLOCKS; i++) { const y = arr ? arr[i][1] : slotPose(Math.floor(i / 3), 0).p[1]; const l = layerOf(y); lay[i] = l; cnt[l] = (cnt[l] || 0) + 1; if (l > top) top = l; } return { lay, cnt, top }; }
  function allowed(id) {
    const arr = v.mode === 'mine' && v.sim ? v.sim.bodies.map(b => { const t = b.translation(); return [t.x, t.y, t.z]; }) : v.poses, lo = layoutOf(arr), l = lo.lay[id];
    if (l > lo.top - 3) return 'The top 3 rows can’t be touched'; if (lo.cnt[l] < 2) return 'That’s the last block in its row'; return null;
  }

  // ---------- state coming from the room
  v.update = function (st) {
    if (!st.poses) v.firstSet = false;
    v.st = st; v.sel = st.sel === undefined ? null : st.sel; v.over = !!st.over;
    if (st.poses && !(v.mode === 'mine' || v.mode === 'placing' || v.mode === 'falling')) setTargets(st.poses);
    if (!st.poses && !st.fall && v.mode === 'watch' && v.poses) { v.poses = null; resetTargets(); }
    v.canPlay = !!st.canPlay && !st.over; v.botMode = !!st.bot;
    if (st.fall && v.mode !== 'falling' && v.fallKey !== st.fallKey && v.fallKey !== 'local') { v.fallKey = st.fallKey; startFall(st.fall); }
    if (v.canPlay && v.mode === 'watch') startTurn();
    if (!v.canPlay && v.mode === 'mine' && !v.grab) endTurnToWatch();
    if (st.sel !== undefined && v.mode !== 'mine') v.sel = st.sel;
  };
  function setTargets(poses) {
    v.poses = poses;
    if (v.firstSet) { for (let i = 0; i < NBLOCKS; i++) { const a = poses[i]; cur[i].p.set(a[0], a[1], a[2]); cur[i].q.set(a[3], a[4], a[5], a[6]); } }
    for (let i = 0; i < NBLOCKS; i++) { const a = poses[i]; tgt[i].p.set(a[0], a[1], a[2]); tgt[i].q.set(a[3], a[4], a[5], a[6]);
      if (!v.carry && cur[i].p.distanceTo(tgt[i].p) > 0.45 && !v.firstSet) startCarry(i); }
    v.firstSet = false;
  }
  function resetTargets() { for (let i = 0; i < NBLOCKS; i++) { const sp = slotPose(Math.floor(i / 3), i % 3); tgt[i].p.set(...sp.p); tgt[i].q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), sp.yaw); cur[i].p.copy(tgt[i].p); cur[i].q.copy(tgt[i].q); } }
  function startCarry(i) {                       // spectators: the pulled block is slid out, lifted, and set on top (never through the tower)
    const c = cur[i], ax = new THREE.Vector3(1, 0, 0).applyQuaternion(c.q), dir = Math.sign(ax.x * c.p.x + ax.z * c.p.z) || 1, out = c.p.clone().addScaledVector(ax, dir * (L + 0.12));
    v.carry = { i, t: 0, p0: c.p.clone(), out, up: new THREE.Vector3(out.x, tgt[i].p.y + 0.4, out.z), p1: tgt[i].p.clone(), q0: c.q.clone() };
  }
  function advCarry(dt) {
    const k = v.carry; if (!k) return; k.t += dt / 1.25; const c = cur[k.i], t = Math.min(1, k.t);
    if (t < 0.3) c.p.lerpVectors(k.p0, k.out, t / 0.3); else if (t < 0.6) c.p.lerpVectors(k.out, k.up, (t - 0.3) / 0.3); else c.p.lerpVectors(k.up, k.p1, (t - 0.6) / 0.4);
    c.q.slerp(tgt[k.i].q, Math.min(1, dt * 5)); if (t >= 1) { c.p.copy(k.p1); v.carry = null; v.flash = { id: k.i, t0: performance.now() }; }
  }

  // ---------- the puller's turn
  function startTurn() {
    const sim = new TowerSim(RAPIER); if (v.poses) sim.load(v.poses); else { sim.build(); }
    for (let i = 0; i < 240; i++) sim.world.step();
    v.bot = null; v.sim = sim; v.mode = 'mine'; v.base = sim.bodies.map(b => b.translation().y); v.grab = null; v.settle = null;
  }
  function botPick() {                                   // a robot picks the safest block it can: a full row's middle block, nearest the tower's axis
    const arr = v.sim.bodies.map(b => { const t = b.translation(); return [t.x, t.y, t.z]; }), lo = layoutOf(arr), c = [];
    for (let i = 0; i < NBLOCKS; i++) { if (allowed(i)) continue; const p = arr[i]; c.push({ i, s: (lo.cnt[lo.lay[i]] === 3 ? 0 : 10) + Math.hypot(p[0], p[2]) + Math.random() * 0.25 }); }
    c.sort((a, b) => a.s - b.s); return c.length ? c[Math.random() < 0.2 && c.length > 1 ? 1 : 0].i : null;
  }
  function botDrive(dt) {
    const sim = v.sim, b = v.bot || (v.bot = { t: 0, ph: 0, id: null, d0: 0 }); b.t += dt;
    if (b.ph === 0) { if (b.t < 1.3) return; const id = botPick(); if (id === null) { b.ph = 9; return; } b.id = id; v.sel = id; cb.onSelect && cb.onSelect(id); b.ph = 1; b.t = 0; }
    else if (b.ph === 1) { if (b.t < 0.9) return; sim.grab(b.id); const ap = axisPx(b.id); v.grab = { id: b.id, ...ap, px0: 0, py0: 0, d0: sim.hold.d }; b.d0 = sim.hold.d; v.lastCheck = 0; b.ph = 2; b.t = 0; }
    else if (b.ph === 2 && sim.hold) sim.pullTo(Math.min(L + 0.3, b.d0 + b.t * 0.7));
  }
  function endTurnToWatch() { if (v.sim) { v.poses = v.sim.snapshot(); setTargets(v.poses); } v.sim = null; v.mode = 'watch'; v.grab = null; }
  function startFall(poses) {
    const sim = new TowerSim(RAPIER); sim.load(poses); v.sim = sim; v.mode = 'falling'; v.fallT = 0; v.fallDone = false; v.shake = 0.5; v.grab = null; cb.onFallStart && cb.onFallStart();
  }
  function collapseNow() {
    const poses = v.sim.snapshot(), h = v.sim.hold;
    if (h) { v.sim.held.setBodyType(RAPIER.RigidBodyType.Dynamic, true); v.sim.held = null; v.sim.hold = null; }
    v.mode = 'falling'; v.fallT = 0; v.fallDone = false; v.shake = 0.6; v.grab = null; v.fallKey = 'local'; v.carry = null; v.settle = null;
    cb.onFallStart && cb.onFallStart(); cb.onCollapse && cb.onCollapse(poses);
  }

  // ---------- frame loop
  let last = performance.now(), raf = 0;
  function frame(now) {
    if (v.destroyed) return; raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now; const sim = v.sim;
    if (sim && (v.mode === 'mine' || v.mode === 'placing' || v.mode === 'falling')) {
      sim.step(dt);
      for (let i = 0; i < NBLOCKS; i++) { const b = sim.bodies[i]; if (!b) continue; const t = b.translation(), q = b.rotation(); cur[i].p.set(t.x, t.y, t.z); cur[i].q.set(q.x, q.y, q.z, q.w); }
      if (v.mode === 'mine' && v.botMode && !v.settle) botDrive(dt);
      if (v.mode === 'mine' && v.grab) {
        const h = sim.hold; v.lastCheck += dt;
        if (v.lastCheck > 0.08) { v.lastCheck = 0; if (sim.fallen(v.base) >= 0) { collapseNow(); } }
        if (v.mode === 'mine' && h && Math.abs(h.d) >= L + 0.06) finishPull();
      }
      if (v.mode === 'placing') stepPlacing(dt);
      if (v.mode === 'falling') { v.fallT += dt; if (!v.fallDone && v.fallT > 3.6) { v.fallDone = true; cb.onFallDone && cb.onFallDone(); } }
    } else { for (let i = 0; i < NBLOCKS; i++) { if (v.carry && v.carry.i === i) continue; const k = Math.min(1, dt * 7); cur[i].p.lerp(tgt[i].p, k); cur[i].q.slerp(tgt[i].q, k); } advCarry(dt); }
    if (v.mode === 'placing' && v.carry2) advCarry2(dt);
    const flashT = v.flash ? (now - v.flash.t0) / 1000 : 9; if (flashT > 1) v.flash = null;
    for (let i = 0; i < NBLOCKS; i++) { const m = meshes[i]; m.position.copy(cur[i].p); m.quaternion.copy(cur[i].q); const sel = (v.mode === 'mine' ? v.sel : v.st && v.st.sel) === i; const flashing = v.flash && v.flash.id === i; const mm = m.material;
      if (sel) { mm.emissive.setHex(0xff9a1f); mm.emissiveIntensity = 0.28 + 0.14 * Math.sin(now / 160); } else if (flashing) { mm.emissive.setHex(0xffcf6a); mm.emissiveIntensity = Math.max(0, 0.6 * (1 - flashT)); } else mm.emissiveIntensity = 0; }
    glowRing.material.opacity = 0.65 + 0.2 * Math.sin(now / 900);
    if (v.shake > 0) { v.shake = Math.max(0, v.shake - dt); const s = v.shake * 0.05; cam.position.x += (Math.random() - 0.5) * s; cam.position.y += (Math.random() - 0.5) * s; }
    else placeCam();
    renderer.render(scene, cam);
  }
  function finishPull() {
    const sim = v.sim, h = sim.hold, id = h.id, rel = sim.release(); v.grab = null; v.mode = 'placing';
    const { T, n } = sim.nextSlot(id), sp = slotPose(T, n), c = cur[id], ax = new THREE.Vector3(1, 0, 0).applyQuaternion(c.q);
    const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), sp.yaw);
    const up = c.p.clone(); up.y = Math.max(up.y, (T + 1.2) * H + 0.3);
    v.carry2 = { id, t: 0, p0: c.p.clone(), p1: new THREE.Vector3(sp.p[0], sp.p[1] + 0.03, sp.p[2]), up, q0: c.q.clone(), q1 };
    cb.onSelect && cb.onSelect(null); v.sel = null;
  }
  function advCarry2(dt) {                                    // the pulled block is carried up and placed on top (physics keeps running underneath)
    const k = v.carry2; k.t += dt / 0.95; const t = Math.min(1, k.t), c = cur[k.id];
    if (t < 0.5) c.p.lerpVectors(k.p0, k.up, t / 0.5); else c.p.lerpVectors(k.up, k.p1, (t - 0.5) / 0.5);
    c.q.slerpQuaternions(k.q0, k.q1, Math.min(1, t * 1.6));
    if (t >= 1) { const id = k.id; v.carry2 = null; v.sim.place(id); v.settle = { t: 0, id }; v.flash = { id, t0: performance.now() }; }
  }
  function stepPlacing(dt) {
    const s = v.settle; if (!s) return; s.t += dt; v.lastCheck += dt;
    if (v.lastCheck > 0.08) { v.lastCheck = 0; if (v.sim.fallen(v.base) >= 0) return collapseNow(); }
    if ((s.t > 1.0 && v.sim.speeds() < 0.05) || s.t > 4.5) {
      if (v.sim.fallen(v.base) >= 0) return collapseNow();
      const poses = v.sim.snapshot(), id = s.id; v.poses = poses; v.settle = null; v.mode = 'watch'; v.sim = null; setTargets(poses); v.canPlay = false;
      cb.onPulled && cb.onPulled(id, poses);
    }
  }

  // ---------- pointer controls
  const ray = new THREE.Raycaster(), ptrs = new Map(); let act = null, pinch0 = 0, r0 = 6;
  function pick(x, y) { const rc = cv.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((x - rc.left) / rc.width) * 2 - 1, -((y - rc.top) / rc.height) * 2 + 1), cam); const hit = ray.intersectObjects(meshes, false)[0]; return hit ? hit.object.userData.id : null; }
  function axisPx(id) {                                       // how many screen pixels one world unit along the block's long axis covers, and which way
    const c = cur[id], ax = new THREE.Vector3(1, 0, 0).applyQuaternion(c.q), rc = cv.getBoundingClientRect();
    const a = c.p.clone().project(cam), b = c.p.clone().addScaledVector(ax, 0.3).project(cam);
    const dx = (b.x - a.x) * rc.width / 2, dy = -(b.y - a.y) * rc.height / 2, len = Math.hypot(dx, dy) / 0.3;
    return { ux: dx / (Math.hypot(dx, dy) || 1), uy: dy / (Math.hypot(dx, dy) || 1), ppu: Math.max(60, len) };
  }
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now() });
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y); r0 = o.r; act = 'pinch'; if (v.grab) v.grab.hold = false; return; }
    act = 'orbit';
    if (v.mode === 'mine' && v.sel !== null && !v.settle) {
      const id = v.botMode ? null : pick(e.clientX, e.clientY);
      if (id === v.sel) { const sim = v.sim; if (!sim.hold) sim.grab(id); const ap = axisPx(id); v.grab = { id, ...ap, px0: e.clientX, py0: e.clientY, d0: sim.hold.d }; act = 'pull'; v.lastCheck = 0; cb.onPullStart && cb.onPullStart(); }
    }
  });
  cv.addEventListener('pointermove', e => {
    const p = ptrs.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (act === 'pinch' && ptrs.size === 2) { const [a, b] = [...ptrs.values()]; o.r = Math.max(2.6, Math.min(9.5, r0 * pinch0 / Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)))); }
    else if (act === 'pull' && v.grab && v.sim && v.sim.hold) { const g = v.grab, s = ((e.clientX - g.px0) * g.ux + (e.clientY - g.py0) * g.uy) / g.ppu; v.sim.pullTo(Math.max(-(L + 0.3), Math.min(L + 0.3, g.d0 + s))); }
    else if (act === 'orbit') { o.th -= dx * 0.0085; o.ph = Math.max(0.28, Math.min(1.52, o.ph - dy * 0.006)); }
  });
  const up = e => {
    const p = ptrs.get(e.pointerId); if (!p) return; ptrs.delete(e.pointerId);
    const moved = Math.hypot(e.clientX - p.x0, e.clientY - p.y0), quick = performance.now() - p.t0 < 420;
    if (act === 'pull') { const sim = v.sim; if (sim && sim.hold && Math.abs(sim.hold.d) < 0.05 && Math.abs(sim.hold.target) < 0.08) { sim.ungrab(); v.grab = null; } else if (sim && sim.hold) { v.grab.px0 = 0; } if (v.mode === 'mine' && v.grab === null) { /* pushed fully back in */ } }
    else if (act === 'orbit' && moved < 9 && quick && ptrs.size === 0) tap(e.clientX, e.clientY);
    if (ptrs.size === 0) act = null; else if (ptrs.size === 1) act = 'orbit';
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); o.r = Math.max(2.6, Math.min(9.5, o.r * (1 + Math.sign(e.deltaY) * 0.08))); }, { passive: false });
  function tap(x, y) {
    if (v.botMode) return;
    const id = pick(x, y);
    if (v.mode === 'mine' && !v.settle && !(v.sim && v.sim.hold)) {
      if (id === null) { if (v.sel !== null) { v.sel = null; cb.onSelect && cb.onSelect(null); } return; }
      if (id === v.sel) { v.sel = null; cb.onSelect && cb.onSelect(null); return; }
      const why = allowed(id); if (why) { cb.onBlocked && cb.onBlocked(why, id); return; }
      v.sel = id; cb.onSelect && cb.onSelect(id); return;
    }
    if (id !== null && cb.onInspect) cb.onInspect(id);
  }
  v.screenOf = id => { const rc = cv.getBoundingClientRect(), p = cur[id].p.clone().project(cam); return { x: rc.left + (p.x + 1) / 2 * rc.width, y: rc.top + (1 - p.y) / 2 * rc.height, mode: v.mode, sel: v.sel, hold: v.heldInfo() }; };
  v.heldInfo = () => (v.sim && v.sim.hold) ? { id: v.sim.hold.id, d: v.sim.hold.d } : null;
  v.reset = () => { v.mode = 'watch'; v.sim = null; v.poses = null; v.fallKey = null; v.carry = null; v.carry2 = null; v.settle = null; v.grab = null; v.sel = null; resetTargets(); v.shake = 0; };
  v.setView = (th, ph, r) => { if (th !== undefined) o.th = th; if (ph !== undefined) o.ph = ph; if (r !== undefined) o.r = r; };
  v.destroy = () => { v.destroyed = true; cancelAnimationFrame(raf); ro.disconnect(); renderer.dispose(); cv.remove(); };
  v.firstSet = true; raf = requestAnimationFrame(frame);
  return v;
}
