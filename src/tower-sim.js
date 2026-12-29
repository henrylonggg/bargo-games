// Tipsy Tower physics: a real rigid-body Jenga tower (Rapier). Shared by the browser bundle and the node tuning tests.
// Units: ×10 metres (block 7.5 × 2.5 × 1.5 cm → 0.75 × 0.25 × 0.15), gravity scaled the same so it moves at real-life speed.
export const DIM = { L: 0.75, W: 0.25, H: 0.15 };
export const NBLOCKS = 54;
export const CFG = { G: -98.1, DT: 1 / 240, freq: 120, iters: 12, unit: 0.5, heldFr: 0.04 };
let G = CFG.G, DT = CFG.DT;

// small deterministic-able RNG for manufacturing tolerances (not security relevant)
export const rnd = () => Math.random();
export const gauss = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

export function layerOf(y) { return Math.round(y / DIM.H - 0.5); }
export function slotPose(layer, slot, gap = 0.0015) {          // nominal pose for slot 0..2 of a layer (even layers lie along X, odd along Z)
  const off = (slot - 1) * (DIM.W + gap), y = DIM.H * (layer + 0.5);
  return layer % 2 === 0 ? { p: [0, y, off], yaw: 0 } : { p: [off, y, 0], yaw: Math.PI / 2 };
}
const quatYaw = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];

export class TowerSim {
  constructor(R) {
    this.R = R; this.world = new R.World({ x: 0, y: CFG.G, z: 0 });
    G = CFG.G; DT = CFG.DT; const ip = this.world.integrationParameters; ip.dt = DT; ip.numSolverIterations = CFG.iters; ip.lengthUnit = CFG.unit; ip.contact_natural_frequency = CFG.freq;
    const tab = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    this.world.createCollider(R.ColliderDesc.cuboid(6, 0.5, 6).setFriction(0.9).setRestitution(0), tab);
    this.bodies = []; this.specs = []; this.held = null; this.acc = 0;
  }
  _make(id, p, q, dyn = true) {
    const R = this.R, s = this.specs[id] || (this.specs[id] = {                       // every block is a hair different, like real wooden ones
      sx: DIM.L * (1 + gauss() * 0.0012), sy: DIM.H * (1 + gauss() * 0.0015), sz: DIM.W * (1 + gauss() * 0.0015),
      fr: Math.min(0.62, Math.max(0.3, 0.46 + gauss() * 0.04)), den: 1 + gauss() * 0.03 });
    const d = (dyn ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.kinematicPositionBased()).setTranslation(p[0], p[1], p[2]).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] })
      .setLinearDamping(0.05).setAngularDamping(0.2).setCanSleep(true);
    const b = this.world.createRigidBody(d);
    const cd = R.ColliderDesc.cuboid(s.sx / 2, s.sy / 2, s.sz / 2).setFriction(dyn ? s.fr : CFG.heldFr).setRestitution(0).setDensity(s.den);
    if (!dyn) cd.setFrictionCombineRule(R.CoefficientCombineRule.Min);        // a gently wiggled, pushed-out block slides far easier than a dead-weight one
    this.world.createCollider(cd, b);
    this.bodies[id] = b; return b;
  }
  build() {                                                                   // fresh 18-layer tower
    for (let L = 0; L < 18; L++) for (let k = 0; k < 3; k++) { const sp = slotPose(L, k); this._make(L * 3 + k, sp.p, quatYaw(sp.yaw)); }
  }
  load(poses) {                                                               // poses: [[x,y,z,qx,qy,qz,qw] ×54]
    for (let i = 0; i < NBLOCKS; i++) { const a = poses[i]; if (this.bodies[i]) this.world.removeRigidBody(this.bodies[i]); this._make(i, [a[0], a[1], a[2]], [a[3], a[4], a[5], a[6]]); }
  }
  snapshot() {
    return this.bodies.map(b => { const t = b.translation(), r = b.rotation(); return [t.x, t.y, t.z, r.x, r.y, r.z, r.w].map(v => Math.round(v * 10000) / 10000); });
  }
  setKinematic(on) {                                                          // freeze (spectators) or wake (collapse) every block
    for (const b of this.bodies) { if (!b || b === this.held) continue; b.setBodyType(on ? this.R.RigidBodyType.KinematicPositionBased : this.R.RigidBodyType.Dynamic, true); }
  }
  step(dt) {                                                                  // fixed 120 Hz steps
    this.acc += Math.min(dt, 0.05); let n = 0;
    while (this.acc >= DT && n++ < 8) { this._moveHeld(DT); this.world.step(); this.acc -= DT; }
  }
  // ---- careful pull: the chosen block becomes a kinematic body that slides along its long axis, speed-limited like a steady hand
  grab(id) {
    const b = this.bodies[id], t = b.translation(), r = b.rotation(), q = [r.x, r.y, r.z, r.w];
    const yaw = 2 * Math.atan2(q[1], q[3]);
    this.world.removeRigidBody(b); const k = this._make(id, [t.x, t.y, t.z], q, false);
    this.held = k; this.hold = { id, home: [t.x, t.y, t.z], q, axis: [Math.cos(yaw), 0, -Math.sin(yaw)], d: 0, target: 0, v: 0 };
    return this.hold;
  }
  pullTo(d) { if (this.hold) this.hold.target = d; }
  _moveHeld(dt) {
    const h = this.hold; if (!h) return;
    const vmax = 0.42, amax = 1.6;                                            // ≈ one block length every 2 s, gentle start/stop
    const err = h.target - h.d; let want = Math.max(-vmax, Math.min(vmax, err * 6));
    const dv = Math.max(-amax * dt, Math.min(amax * dt, want - h.v)); h.v += dv; h.d += h.v * dt;
    // a careful hand is not perfectly steady: tiny lateral/vertical tremor
    const tr = 0.0006; h.tx = (h.tx || 0) * 0.9 + gauss() * tr * 0.1; h.ty = (h.ty || 0) * 0.9 + gauss() * tr * 0.05;
    this.held.setNextKinematicTranslation({ x: h.home[0] + h.axis[0] * h.d + h.tx * -h.axis[2], y: h.home[1] + h.ty, z: h.home[2] + h.axis[2] * h.d + h.tx * h.axis[0] });
  }
  release() { const h = this.hold; this.hold = null; this.held = null; if (!h) return; const t = this.bodies[h.id].translation(), r = this.bodies[h.id].rotation(); this.world.removeRigidBody(this.bodies[h.id]); this.bodies[h.id] = null; return { t, r }; }
  // ---- placing the block back on top (imperfect, like a human: small position + yaw error)
  top() { let mx = -1; this.bodies.forEach((b, i) => { if (b && i !== (this.hold && this.hold.id)) { const L = layerOf(b.translation().y); if (L > mx) mx = L; } }); return mx; }
  layerBlocks(L) { const out = []; this.bodies.forEach((b, i) => { if (b && layerOf(b.translation().y) === L) out.push(i); }); return out; }
  nextSlot(id) { let T = this.top(), n = this.layerBlocks(T).filter(i => i !== id).length; if (n >= 3) { T++; n = 0; } return { T, n }; }
  ungrab() {                                                                  // let go of a half-pulled block (pushed back in): it becomes an ordinary body again
    const h = this.hold; if (!h) return; const b = this.bodies[h.id], t = b.translation(), r = b.rotation();
    this.world.removeRigidBody(b); this.held = null; this.hold = null; this._make(h.id, [t.x, t.y, t.z], [r.x, r.y, r.z, r.w], true);
  }
  place(id) {
    const { T, n } = this.nextSlot(id);
    const sp = slotPose(T, n), e = 0.004;
    const yaw = sp.yaw + gauss() * 0.012, p = [sp.p[0] + gauss() * e, sp.p[1] + 0.03, sp.p[2] + gauss() * e];
    this._make(id, p, quatYaw(yaw), true); return { layer: T, slot: n };
  }
  // ---- health checks
  speeds() { let m = 0; for (const b of this.bodies) { if (!b || b === this.held) continue; const v = b.linvel(), a = b.angvel(); m = Math.max(m, Math.hypot(v.x, v.y, v.z) + 0.3 * Math.hypot(a.x, a.y, a.z)); } return m; }
  fallen(base) {                                                              // base: [id → expected layer centre y] captured when the turn began
    for (let i = 0; i < NBLOCKS; i++) { const b = this.bodies[i]; if (!b || (this.hold && this.hold.id === i)) continue;
      const t = b.translation(), r = b.rotation(), up = 1 - 2 * (r.x * r.x + r.z * r.z);
      if (t.y < base[i] - DIM.H * 0.55 || up < 0.82 || Math.hypot(t.x, t.z) > 1.15) return i; }
    return -1;
  }
}
