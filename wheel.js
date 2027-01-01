'use strict';
/* The prize pool and the per-spin board. Each spin shows BOARD_N slots drawn from the pool (weighted by odds),
   never with two identical prizes side by side (also not across the seam), and the winner is a random slot. */
const WHEEL = [['xp100', 9], ['xp250', 5], ['xp500', 3], ['xp1000', 0.6], ['coin100', 5], ['coin250', 2], ['coin500', 0.6], ['boost2', 3], ['boost3', 0.6], ['levelup', 1.6], ['double', 0.6], ['common', 7], ['rare', 5], ['epic', 2], ['legendary', 1.2]];
const BOARD_N = 16;
const CAP = { double: 1, xp1000: 1, boost3: 1, levelup: 1, coin500: 1, coin250: 2, epic: 2, legendary: 2, boost2: 2 };     // max copies of a prize on one board (everything else: 2)
function genBoard(rng) {
  rng = rng || Math.random;
  for (let tries = 0; tries < 500; tries++) {
    const b = [], cnt = {}; let ok = true;
    for (let i = 0; i < BOARD_N && ok; i++) {
      const pool = WHEEL.filter(([id]) => id !== b[i - 1] && (cnt[id] || 0) < (CAP[id] || 2) && !(i === BOARD_N - 1 && id === b[0]));
      if (!pool.length) { ok = false; break; }
      let r = rng() * pool.reduce((a, c) => a + c[1], 0), pick = pool[pool.length - 1][0];
      for (const c of pool) { if ((r -= c[1]) < 0) { pick = c[0]; break; } }
      b.push(pick); cnt[pick] = (cnt[pick] || 0) + 1;
    }
    if (ok && b.length === BOARD_N) return b;
  }
  return WHEEL.map(w => w[0]).slice(0, BOARD_N);        // unreachable in practice
}
function odds(n) {                // real chance (in %) that the winning slot is each prize, measured over n random boards
  const win = {}; n = n || 20000;
  for (let i = 0; i < n; i++) { const b = genBoard(), t = b[Math.floor(Math.random() * b.length)]; win[t] = (win[t] || 0) + 1; }
  return Object.fromEntries(WHEEL.map(([id]) => [id, Math.round((win[id] || 0) / n * 1000) / 10]));
}
module.exports = { WHEEL, BOARD_N, genBoard, odds };
