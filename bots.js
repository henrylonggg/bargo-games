'use strict';
/* Robot opponents. Pure decision helpers: the server calls these on a robot's turn and plays the result through the normal game engines. */
const { Golf } = require('./golf');
const { Poker } = require('./poker');
const NAMES = ['milo', 'juno', 'bram'];
const isBotName = n => NAMES.some(x => x.toLowerCase() === String(n || '').toLowerCase());
const MEM = new WeakMap();          // per-game robot memory (what each robot has peeked at / placed) — never sent to clients

function golfMem(g, name) {
  let m = MEM.get(g); if (!m) { m = {}; MEM.set(g, m); }
  let b = m[name]; if (!b || b.hands !== g.hands) { b = m[name] = { hands: g.hands, known: {}, turns: 0, peeked: false }; }
  return b;
}
/* One golf action for a robot. Returns {op, ...args} or null. */
function golfMove(g, name) {
  const h = g.hands[name]; if (!h) return null;
  const mem = golfMem(g, name), val = c => Golf.value(c, g.rule);
  if (!mem.peeked) { mem.peeked = true; const pk = Golf.peek(g, name); if (pk) { mem.known[h.length - 2] = pk[0].v; mem.known[h.length - 1] = pk[1].v; } }
  const idxs = h.map((_, i) => i), knownIdx = idxs.filter(i => mem.known[i] !== undefined), unknownIdx = idxs.filter(i => mem.known[i] === undefined);
  const est = idxs.reduce((s, i) => s + (mem.known[i] !== undefined ? mem.known[i] : 5), 0);
  if (!g.drawn) {
    mem.turns++;
    if (!g.knock && knownIdx.length >= h.length - 1 && (est <= 3 || (est <= 6 && mem.turns >= 4) || mem.turns >= 9)) return { op: 'knock' };
    const top = g.discard[g.discard.length - 1], worst = knownIdx.length ? Math.max(...knownIdx.map(i => mem.known[i])) : 10;
    if (top && g.discard.length) { const tv = val(top); if (tv <= 2 || (tv <= 4 && (unknownIdx.length || worst - tv >= 2)) || worst - tv >= 4) return { op: 'draw', from: 'discard' }; }
    return { op: 'draw', from: 'deck' };
  }
  const v = val(g.drawn.card), from = g.drawn.from;
  let worstI = -1, worstV = -99; knownIdx.forEach(i => { if (mem.known[i] > worstV) { worstV = mem.known[i]; worstI = i; } });
  let pick = -1;
  if (worstI >= 0 && worstV - v >= 2) pick = worstI;                       // clear improvement on a card I know
  else if (unknownIdx.length && v <= 3) pick = unknownIdx[Math.floor(Math.random() * unknownIdx.length)];   // a good card is worth more than the average unknown one
  else if (from === 'discard') pick = unknownIdx.length ? unknownIdx[0] : worstI;                           // taken from the discard pile: must be swapped in
  if (pick < 0) return { op: 'discard' };
  mem.known[pick] = v; return { op: 'swap', idx: pick };
}
function golfRule() { const ids = Object.keys(Golf.RULES); return ids[Math.floor(Math.random() * ids.length)]; }

/* Poker: Monte-Carlo win chance vs the other live hands, compared with what folding costs on this street. */
function pokerChoice(g, p) {
  const shown = g.board.slice(0, g.shown), opps = g.players.filter(x => x.in && x !== p).length + (g.house ? 1 : 0);
  if (!opps) return 'stay';
  const used = new Set(p.hole.concat(shown).map(c => c.s + c.r)), pool = [];
  for (const s of 'SHDC') for (let r = 2; r <= 14; r++) if (!used.has(s + r)) pool.push({ r, s });
  const need = 5 - shown.length + opps * 2; let win = 0; const N = 220;
  for (let t = 0; t < N; t++) {
    for (let i = 0; i < need; i++) { const j = i + Math.floor(Math.random() * (pool.length - i)); const x = pool[i]; pool[i] = pool[j]; pool[j] = x; }
    const board = shown.concat(pool.slice(0, 5 - shown.length)), me = Poker.best7(p.hole.concat(board)); let res = 1;
    for (let o = 0; o < opps; o++) { const k = 5 - shown.length + o * 2, c = Poker.cmp(me, Poker.best7(pool.slice(k, k + 2).concat(board))); if (c < 0) { res = 0; break; } if (c === 0) res = Math.min(res, 0.5); }
    win += res;
  }
  const eq = win / N, fold = { pre: 0.75, flop: 1, turn: 1, river: 1.3 }[g.phase] || 1;
  if ((1 - eq) * 1.15 >= fold + 0.05) return 'fold';
  const rm = Poker.raiseOf(g, p); if (rm && eq > (g.phase === 'river' ? 0.78 : 0.7) && Math.random() < 0.6) return 'raise';
  return 'stay';
}
module.exports = { NAMES, isBotName, golfMove, golfRule, pokerChoice };
