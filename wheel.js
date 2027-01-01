'use strict';
/* Every wheel is dealt the same way: 2 XP prizes, 2 coin prizes, 1 XP booster, 1 level up, and one card each of
   Common / Rare / Epic / Legendary (10 full slots), plus two half-size Double slots exactly opposite each other.
   Identical-kind prizes never touch. The winner is chosen by the odds below, so the rare stuff is rare. */
const WEIGHT = { xp100: 20, xp250: 14, xp500: 8, xp1000: 2.5, levelup: 3, coin100: 16, coin250: 9, coin500: 3, boost2: 9, boost3: 3, common: 22, rare: 13, epic: 7, legendary: 3.5, double: 2.5 };
const XP_POOL = [['xp100', 45], ['xp250', 30], ['xp500', 15], ['xp1000', 5]];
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
/* paid lucky wheels: a fixed 12-slot board; 35% of spins land on X (no prize) */
const G_BOARD = ['x', 'm1.5', 'x', 'm2', 'm3', 'x', 'm1.5', 'double', 'm5', 'x', 'm2', 'm10'];
const G_W = { x: 8.75, 'm1.5': 12.5, m2: 8.5, m3: 11, m5: 6, m10: 1.5, double: 4.5 };
function gPick(board, allowDouble, rng) {
  rng = rng || Math.random; const cand = board.map((id, i) => i).filter(i => allowDouble || board[i] !== 'double');
  let r = rng() * cand.reduce((a, i) => a + G_W[board[i]], 0);
  for (const i of cand) { if ((r -= G_W[board[i]]) < 0) return i; } return cand[cand.length - 1];
}
function gOdds(board) { const tot = board.reduce((a, id) => a + G_W[id], 0), o = {}; board.forEach(id => { o[id] = Math.round(((o[id] || 0) * 10 + G_W[id] / tot * 1000)) / 10; }); return o; }
module.exports = { WEIGHT, BOARD_N, genBoard, pickIdx, boardOdds, G_BOARD, gPick, gOdds };
