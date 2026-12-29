// Node tuning harness: plays random careful pulls until the tower falls, reports how long towers last.
import RAPIER from '@dimforge/rapier3d-compat';
import { TowerSim, DIM, CFG, layerOf } from '../src/tower-sim.js';
await RAPIER.init();
const games = +process.argv[2] || 8, SMART = process.argv[3] === 'smart';
const lateral = (s, i) => { const t = s.bodies[i].translation(); const L = layerOf(t.y); return L % 2 === 0 ? t.z : t.x; };
function runTurn(s, rng) {
  const base = s.bodies.map(b => b.translation().y);
  const lay = {}; s.bodies.forEach((b, i) => { const L = layerOf(b.translation().y); (lay[L] = lay[L] || []).push(i); });
  const top = Math.max(...Object.keys(lay).map(Number));
  const ok = []; for (const L of Object.keys(lay).map(Number)) if (L <= top - 3 && lay[L].length > 1) {
    const full = lay[L].length === 3, sorted = lay[L].slice().sort((a, b) => lateral(s, a) - lateral(s, b));
    if (SMART) { if (full) { ok.push(sorted[1], sorted[1], sorted[1], sorted[0], sorted[2]); } }
    else ok.push(...lay[L]); }
  if (!ok.length) { for (const L of Object.keys(lay).map(Number)) if (L <= top - 3 && lay[L].length > 1) ok.push(...lay[L]); }
  const id = ok[Math.floor(rng() * ok.length)];
  const h = s.grab(id); s.pullTo(DIM.L + 0.3);
  let t = 0; while (t < 8) { s.world.step(); s._moveHeld(CFG.DT); t += CFG.DT; if (Math.abs(h.d - (DIM.L + 0.3)) < 0.01 && Math.abs(h.v) < 0.02) break; if (Math.round(t / CFG.DT) % 24 === 0 && s.fallen(base) >= 0) return { fell: true, why: 'pull L'+Math.floor(id/3)+' s'+(id%3)+' blk'+s.fallen(base)+' L'+Math.floor(s.fallen(base)/3), id }; }
  s.release(); s.place(id);
  for (let k = 0; k < 4 / CFG.DT; k++) { s.world.step(); if (k % 24 === 0 && s.fallen(base) >= 0) return { fell: true, why: 'place', id }; if (k > 0.8 / CFG.DT && s.speeds() < 0.05) break; }
  return { fell: s.fallen(base) >= 0, why: 'settle', id };
}
const res = [];
for (let g = 0; g < games; g++) {
  const s = new TowerSim(RAPIER); s.build(); for (let i = 0; i < 2 / CFG.DT; i++) s.world.step();
  let n = 0, last; while (n < 120) { last = runTurn(s, Math.random); if (last.fell) break; n++; }
  res.push(n); process.stdout.write(`game ${g + 1}: ${n} safe pulls then fell (${last.why})\n`);
}
res.sort((a, b) => a - b); console.log('median', res[Math.floor(res.length / 2)], 'min', res[0], 'max', res[res.length - 1]);
