'use strict';
/* Kings Cup (BARGO Lite) engine, server-authoritative.
   52 cards are fanned face down in a ring around a beer can. On your turn you pull one (you may pick which, the identity is hidden until it is pulled).
   Every pull tugs the can like a Jenga block: the chance it cracks grows with every gap, with lopsided gaps, and when the neighbours are already gone.
   The 4th King always cracks it. Whoever cracks the can loses and finishes their beer. Every other drink is a 4 count (0.75 s each by default).
   A card that was pulled safely is tucked under the can's tab, face up, so everybody can see the fan. */
const N = 52;
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const DRINK = 4;
/* what each rank does: 'all' everyone counts, 'me' the drawer counts, 'one'/'multi' the drawer picks who counts, 'none' is a social rule */
const MODE = ['all', 'one', 'me', 'one', 'multi', 'multi', 'one', 'none', 'one', 'one', 'none', 'none', 'none'];
const PICK_TXT = { 1: 'Pick someone to drink', 3: 'Who touched the floor last?', 4: 'Pick the guys who drink', 5: 'Pick the girls who drink', 6: 'Who pointed up last?', 8: 'Who ran out of rhymes?', 9: 'Who ran out of answers?' };
const Kings = {
  RANKS, DRINK,
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  create(players, opts) {
    const ring = []; for (let s = 0; s < 4; s++) for (let r = 0; r < 13; r++) ring.push({ r, s }); shuffle(ring);
    return { kind: 'kings', gid: Math.random().toString(36).slice(2, 10), solo: true, opts: { countSec: Kings.clampSec(opts && opts.countSec) }, players: players.map(p => ({ id: p.id, name: p.name, left: false })), turn: 0,
      ring, gone: [], tab: [], kings: 0, phase: 'play', cur: null, pick: null, pending: null, cracked: null, over: false, evSeq: 0 };
  },
  actor(g) { return g.players[g.turn]; },
  active(g) { return g.players.filter(p => !p.left); },
  hazard(g, i) {                                   // the chance the can cracks if card i is pulled right now
    const c = g.ring[i]; if (c.r === 12 && g.kings >= 3) return 1;            // the 4th King always does it
    const n = g.gone.length; let sx = 0, sz = 0; g.gone.forEach(k => { const th = k / N * Math.PI * 2; sx += Math.sin(th); sz += Math.cos(th); });
    const m = Math.hypot(sx, sz) / N; let near = 0;                           // lopsided gaps lean the can, like pulling Jenga blocks from one side
    for (const d of [-2, -1, 1, 2]) if (g.gone.includes((i + d + N) % N)) near += Math.abs(d) === 1 ? 1 : .5;
    return Math.min(.85, .008 + .00011 * n * n + .55 * m + .035 * near + (c.r === 12 ? .04 * (g.kings + 1) : 0));
  },
  avgHazard(g) { let s = 0, k = 0; for (let i = 0; i < N; i++) if (!g.gone.includes(i)) { s += Kings.hazard(g, i); k++; } return k ? s / k : 1; },
  _next(g) { const n = g.players.length; for (let i = 1; i <= n; i++) { const j = (g.turn + i) % n; if (!g.players[j].left) { g.turn = j; return; } } },
  _finish(g) {                                     // the card is tucked under the tab and the next player is up
    if (g.cur) g.tab.push({ r: g.cur.r, s: g.cur.s }); g.cur = null; g.pick = null; g.pending = null; g.phase = 'play'; Kings._next(g);
  },
  draw(g, name, idx) {
    const a = Kings.actor(g); if (g.over || g.phase !== 'play' || !a || a.name !== name) return { kind: 'error' };
    let i = Math.floor(+idx); if (!(i >= 0 && i < N) || g.gone.includes(i)) { const left = []; for (let k = 0; k < N; k++) if (!g.gone.includes(k)) left.push(k); if (!left.length) return { kind: 'error' }; i = left[Math.floor(Math.random() * left.length)]; }
    const p = Kings.hazard(g, i), c = g.ring[i], crack = Math.random() < p;     // the roll: plain probability, weighted by how wrecked the ring already is
    g.gone.push(i); if (c.r === 12) g.kings++; g.cur = { i, r: c.r, s: c.s };
    if (crack) { g.over = true; g.phase = 'over'; g.cracked = { name, why: c.r === 12 && g.kings >= 4 ? 'king' : 'pressure' }; return { kind: 'crack', name }; }
    const mode = MODE[c.r];
    if (mode === 'me') { g.pending = [{ name, n: DRINK, done: false }]; g.phase = 'count'; }
    else if (mode === 'all') { g.pending = Kings.active(g).map(p => ({ name: p.name, n: DRINK, done: false })); g.phase = 'count'; }
    else if (mode === 'one' || mode === 'multi') { g.pick = { mode, text: PICK_TXT[c.r] || 'Pick who drinks', noSelf: c.r === 1 }; g.phase = 'pick'; }
    else g.phase = 'rule';
    return { kind: 'draw', rank: RANKS[c.r] };
  },
  ok(g, name, rule) {
    const a = Kings.actor(g); if (g.over || g.phase !== 'rule' || !a || a.name !== name) return { kind: 'error' };
    if (g.cur && g.cur.r === 12) { const t = String(rule || '').replace(/\s+/g, ' ').trim().slice(0, 70); if (!t) return { kind: 'error' }; g.rule = { by: name, text: t }; }      // a King writes the rule; it replaces the last one
    Kings._finish(g); return { kind: 'tuck' };
  },
  pick(g, name, names) {
    const a = Kings.actor(g); if (g.over || g.phase !== 'pick' || !g.pick || !a || a.name !== name) return { kind: 'error' };
    const ok = Array.isArray(names) ? [...new Set(names.map(String))].filter(n => g.players.some(p => p.name === n && !p.left) && !(g.pick.noSelf && n === a.name)) : [];
    if (g.pick.mode === 'one' && ok.length !== 1) return { kind: 'error' };
    g.pick = null;
    if (!ok.length) { Kings._finish(g); return { kind: 'tuck' }; }
    g.pending = ok.map(n => ({ name: n, n: DRINK, done: false })); g.phase = 'count'; return { kind: 'pick' };
  },
  countDone(g, name) {
    if (g.over || g.phase !== 'count' || !g.pending) return { kind: 'error' };
    const it = g.pending.find(x => x.name === name && !x.done); if (!it) return { kind: 'error' };
    it.done = true; if (g.pending.every(x => x.done)) { Kings._finish(g); return { kind: 'tuck' }; } return { kind: 'counted' };
  },
  allDone(g) { if (g.phase === 'count' && g.pending) { g.pending.forEach(x => { x.done = true; }); Kings._finish(g); } else if (g.phase === 'rule' || g.phase === 'pick') Kings._finish(g); },   // "drinking off": nothing to count
  onLeave(g, name) {
    const p = g.players.find(x => x.name === name); if (!p) return; p.left = true;
    if (g.players.every(x => x.left)) { g.over = true; g.phase = 'over'; return; }
    if (g.pending) { g.pending.forEach(x => { if (x.name === name) x.done = true; }); if (g.phase === 'count' && g.pending.every(x => x.done)) { Kings._finish(g); return; } }
    if (Kings.actor(g) === p && !g.over && (g.phase === 'rule' || g.phase === 'pick')) Kings._finish(g);
    else if (Kings.actor(g) === p && g.phase === 'play') Kings._next(g);
  },
  view(g) { const { ring, ...rest } = g; const o = JSON.parse(JSON.stringify(rest)); o.hz = Kings.avgHazard(g); o.left = N - g.gone.length; return o; }
};
module.exports = { Kings };
