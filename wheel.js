'use strict';
/* Every wheel is dealt the same way: 2 XP prizes, 2 coin prizes, 1 XP booster, 1 level up, and one card each of
   Common / Rare / Epic / Legendary (10 full slots), plus two half-size Double slots exactly opposite each other.
   Identical-kind prizes never touch. The winner is chosen by the odds below, so the rare stuff is rare. */
const WEIGHT = { xp15: 20, xp35: 14, xp50: 8, xp100: 2.5, levelup: 3, coin100: 16, coin250: 9, coin500: 3, boost2: 9, boost3: 3, common: 22, rare: 13, epic: 7, legendary: 3.5, double: 2.5 };
const XP_POOL = [['xp15', 45], ['xp35', 30], ['xp50', 15], ['xp100', 5]];
const COIN_POOL = [['coin100', 55], ['coin250', 30], ['coin500', 15]];
const BOARD_N = 12;
const pickW = (pool, rng) => { let r = rng() * pool.reduce((a, c) => a + c[1], 0); for (const c of pool) { if ((r -= c[1]) < 0) return c; } return pool[pool.length - 1]; };
const two = (pool, rng) => { const a = pickW(pool, rng), b = pickW(pool.filter(x => x[0] !== a[0]), rng); return [a[0], b[0]]; };
const cat = id => id.startsWith('xp') ? 'xp' : id.startsWith('coin') ? 'coin' : id.startsWith('boost') ? 'boost' : id;
function genBoard(rng) {
  rng = rng || Math.random;
  const items = [...two(XP_POOL, rng), ...two(COIN_POOL, rng), rng() < 0.85 ? 'boost2' : 'boost3', 'levelup', 'common', 'rare', 'epic', 'legendary'];
  for (let tries = 0; tries < 2000; tries++) {
    const a = items.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    const sides = [a.slice(0, 5), a.slice(5)];
    if (sides.every(s => s.every((id, i) => !i || cat(id) !== cat(s[i - 1])))) return ['double', ...sides[0], 'double', ...sides[1]];   // the two doubles sit exactly opposite
  }
  return ['double', ...items.slice(0, 5), 'double', ...items.slice(5)];
}
function pickIdx(board, allowDouble, rng) {
  rng = rng || Math.random; const cand = board.map((id, i) => i).filter(i => allowDouble || board[i] !== 'double');
  let r = rng() * cand.reduce((a, i) => a + WEIGHT[board[i]], 0);
  for (const i of cand) { if ((r -= WEIGHT[board[i]]) < 0) return i; } return cand[cand.length - 1];
}
function boardOdds(board) {             // exact chance (%) that the winning slot is each prize on this wheel
  const tot = board.reduce((a, id) => a + WEIGHT[id], 0), o = {}; board.forEach(id => { o[id] = Math.round((o[id] || 0) * 10 + WEIGHT[id] / tot * 1000) / 10; }); return o;
}
/* paid wheels: each has its own fixed 12-slot board. weights are per slot. 25% of spins land on X (nothing) */
const G = {
  xp:   { board: ['x', 'gx25', 'gx45', 'x', 'gx75', 'double', 'gx115', 'x', 'gx25', 'gx150', 'gx45', 'gx75'], w: { x: 25 / 3, gx25: 12, gx45: 8, gx75: 8, gx115: 8, gx150: 4, double: 6 } },
  caps: { board: ['x', 'gc40', 'gc80', 'x', 'gc140', 'double', 'gc240', 'x', 'gc40', 'gc400', 'gc80', 'gc140'], w: { x: 25 / 3, gc40: 12, gc80: 8, gc140: 8, gc240: 8, gc400: 4, double: 6 } },
  card: { board: ['x', 'common', 'rare', 'x', 'common', 'double', 'epic', 'x', 'rare', 'legendary', 'common', 'epic'], w: { x: 25 / 3, common: 11, rare: 11, epic: 5, legendary: 4, double: 6 } }
};
G.card.w.common = 11; const _cw = G.card.board.filter(i => i === 'common').length; G.card.w.common = 33 / _cw; G.card.w.rare = 22 / 2; G.card.w.epic = 10 / 2; G.card.w.legendary = 4;
function gPick(kind, allowDouble, rng) {
  rng = rng || Math.random; const g = G[kind], b = g.board, cand = b.map((id, i) => i).filter(i => allowDouble || b[i] !== 'double');
  let r = rng() * cand.reduce((a, i) => a + g.w[b[i]], 0);
  for (const i of cand) { if ((r -= g.w[b[i]]) < 0) return i; } return cand[cand.length - 1];
}
module.exports = { WEIGHT, BOARD_N, genBoard, pickIdx, boardOdds, G, gPick };
