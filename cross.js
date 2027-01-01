'use strict';
/* Death Cross engine (server-authoritative). Four outer piles (N, W, E, S) and a centre pile.
   Outer piles: guess higher / lower like Deathbox (miss = the cards in the pile, a tie doubles it).
   After 2 correct in a row you may use the centre: guess the color of the next card, and keep guessing until you miss (miss = the card's face value, A = 11).
   Each reshuffle multiplies the outer-pile penalty. With 10 or fewer cards left after a reshuffle it's color guessing only. The game ends when every card is in the centre. */
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const makeDeck = () => { const d = []; for (const s of 'SHDC') for (let r = 2; r <= 14; r++) d.push({ r, s }); return shuffle(d); };
const RESH = [1, 1.5, 2.25, 3.5, 5];            // outer-pile multiplier after 0,1,2,3,4+ reshuffles
const SPOTS = ['N', 'W', 'E', 'S'];
const MIN_UNLOCK = 2, MIN_PASS = 3, COLOR_ONLY_AT = 10;
const fv = c => c.r === 14 ? 11 : c.r >= 11 ? 10 : c.r;
const isRed = c => c.s === 'H' || c.s === 'D';

const Cross = {
  MULT: RESH,
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  create(players, opts) {
    const g = { kind: 'cross', solo: true, opts: { countSec: Cross.clampSec(opts && opts.countSec) },
      players: players.map(p => ({ id: p.id, name: p.name, left: false })), turn: 0, deck: makeDeck(), piles: {}, center: [], streak: 0, resh: 0, mode: 'normal',
      chain: false, phase: 'play', pending: null, last: null, ending: false, over: false, evSeq: 0 };
    SPOTS.forEach(k => { g.piles[k] = [g.deck.pop()]; });
    return g;
  },
  actor(g) { return g.players[g.turn]; },
  mult(g) { return RESH[Math.min(g.resh, RESH.length - 1)]; },
  _next(g) {
    g.streak = 0; g.chain = false; const n = g.players.length;
    for (let i = 1; i <= n; i++) { const j = (g.turn + i) % n; if (!g.players[j].left && !Cross.sk(g, j)) { g.turn = j; return; } }
  },
  sk(g, j) { const m = g.skip, p = g.players[j]; if (m && m[p.name] > 0) { m[p.name]--; (g.skipLog = g.skipLog || []).push(p.name); return true; } return false; },
  _post(g, ev) {                                   // after a card is placed: empty deck => reshuffle the outer piles (or finish)
    if (g.deck.length) return;
    if (g.mode === 'color') { g.ending = true; return; }
    const pool = SPOTS.flatMap(k => g.piles[k]); if (!pool.length) { g.ending = true; return; }
    g.resh++; g.deck = shuffle(pool); SPOTS.forEach(k => g.piles[k] = []); ev.reshuffle = g.resh;
    if (g.deck.length <= COLOR_ONLY_AT) { g.mode = 'color'; ev.colorOnly = true; }
    else SPOTS.forEach(k => { g.piles[k] = [g.deck.pop()]; });
  },
  guess(g, pile, dir) {
    if (g.over || g.phase !== 'play' || g.mode !== 'normal' || g.chain || !SPOTS.includes(pile) || !['higher', 'lower'].includes(dir) || !Cross.actor(g)) return { kind: 'error' };
    const P = g.piles[pile]; if (!P.length || !g.deck.length) return { kind: 'error' };
    const top = P[P.length - 1], card = g.deck.pop(), tie = card.r === top.r, ok = !tie && (dir === 'higher' ? card.r > top.r : card.r < top.r);
    P.push(card); g.last = { type: 'hl', pile, dir, ok, tie, card };
    const ev = { kind: 'guess', pile, dir, ok, tie, card };
    if (ok) g.streak++;
    else { const size = P.length, n = Math.max(1, Math.round(size * Cross.mult(g) * (tie ? 2 : 1))); g.pending = { n, why: tie ? 'tie' : 'wrong', size, tie, mult: Cross.mult(g) }; g.phase = 'count'; g.streak = 0; ev.n = n; }
    Cross._post(g, ev); return ev;
  },
  color(g, color) {
    if (g.over || g.phase !== 'play' || !['red', 'black'].includes(color) || !Cross.actor(g) || !g.deck.length) return { kind: 'error' };
    if (!(g.mode === 'color' || g.chain || g.streak >= MIN_UNLOCK)) return { kind: 'error' };
    const first = !g.chain, card = g.deck.pop(), ok = (color === 'red') === isRed(card);
    g.center.push(card); g.last = { type: 'color', ok, card, color, first };
    const ev = { kind: 'color', ok, card, color, first };
    if (ok) g.chain = true;                                              // right: safe, and you keep calling colors to feed the middle
    else if (first) { const n = fv(card); g.pending = { n, why: 'color', face: n }; g.phase = 'count'; g.streak = 0; g.chain = false; ev.n = n; }   // the opening call missed: face value
    else { ev.free = true; Cross._next(g); ev.to = Cross.actor(g).name; } // a miss mid-chain is free, the turn just moves on
    Cross._post(g, ev);
    if (g.ending && g.phase === 'play') { g.over = true; g.phase = 'over'; ev.over = true; }
    return ev;
  },
  pass(g) {
    if (g.over || g.phase !== 'play' || g.chain || g.streak < MIN_PASS) return { kind: 'error' };
    Cross._next(g); return { kind: 'pass', to: Cross.actor(g).name };
  },
  countDone(g, name) {
    const p = Cross.actor(g); if (g.phase !== 'count' || !g.pending || !p || p.name !== name) return { kind: 'error' };
    g.pending = null; g.phase = 'play';
    if (g.ending) { g.over = true; g.phase = 'over'; return { kind: 'counted', name, over: true }; }
    Cross._next(g); return { kind: 'counted', name, to: Cross.actor(g).name };
  },
  onLeave(g, name) {
    const p = g.players.find(x => x.name === name); if (!p) return; p.left = true;
    if (g.players.every(x => x.left)) { g.over = true; g.phase = 'over'; return; }
    if (Cross.actor(g) === p && !g.over) { g.pending = null; g.phase = 'play'; Cross._next(g); }
  },
  view(g) { const { deck, ...rest } = g; const o = JSON.parse(JSON.stringify(rest)); o.deckN = deck.length; o.mult = Cross.mult(g); o.centerN = g.center.length; o.center = g.center.slice(-1); return o; }
};
module.exports = { Cross };
