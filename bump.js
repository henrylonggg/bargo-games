'use strict';
/* Speed Bump engine (server-authoritative), a one-rider game like Ride the Bus.
   Eight piles are dealt up front, face up, except pile 1 and pile 5 which are face-down speed bumps. You start on pile 1 (flipping a bump costs 1 drink).
   Standing on piles 1-4 you guess higher/lower for the next pile, standing on 5-8 you guess its color (from pile 8 it is the finish).
   Right: the drawn card is placed on your pile and you move one pile right onto the next dealt pile. Wrong: a 3 count and one pile left; if that lands on a bump it is a 6 count. Flipping a bump is one drink (6 counts).
   Win by crossing the end; if the deck runs out first, you lose. */
const COUNTS_PER_DRINK = 6, N = 8, BUMPS = [0, 4];
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const makeDeck = () => { const d = []; for (const s of 'SHDC') for (let r = 2; r <= 14; r++) d.push({ r, s }); return shuffle(d); };
const Bump = {
  BUMPS, N,
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  create(players, opts) {
    const g = { kind: 'bump', solo: false, opts: { countSec: Bump.clampSec(opts && opts.countSec) }, players: players.map(p => ({ id: p.id, name: p.name, left: false, done: false, cards: 0, wrong: 0, correct: 0 })),
      turn: 0, pos: 0, piles: Array(N).fill(null), pending: null, last: null, deck: makeDeck(), drawn: 0, over: false, won: false, phase: 'ride', evSeq: 0 };
    for (let i = 0; i < N; i++) g.piles[i] = g.deck.pop();       // all eight piles are dealt up front, face up except the two speed bumps (piles 1 and 5), which are face down
    g.drawn = N; g.down = BUMPS.slice();
    return g;
  },
  actor(g) { return g.players[g.turn]; },
  stageOf(g) { return g.pos < 4 ? 'hilo' : 'color'; },
  _lose(g) { g.over = true; g.phase = 'over'; g.won = false; const p = Bump.actor(g); if (p) p.done = true; },
  flip(g, name) {
    const p = Bump.actor(g); if (g.over || g.pending || !p || p.name !== name || p.left || p.done || !(g.down || []).includes(g.pos)) return { kind: 'error' };
    g.down = g.down.filter(i => i !== g.pos); g.pending = { drinks: 1, n: COUNTS_PER_DRINK, why: 'flip' };
    return { kind: 'bump', flip: true, card: g.piles[g.pos], stage: g.pos, name: p.name, drinks: 1 };
  },
  guess(g, guess) {
    const p = Bump.actor(g); if (g.over || g.pending || !p || p.left || p.done || (g.down || []).includes(g.pos)) return { kind: 'error' };
    const hilo = g.pos < 4; if (!(hilo ? ['higher', 'lower'] : ['red', 'black']).includes(guess)) return { kind: 'error' };
    if (!g.deck.length) { Bump._lose(g); return { kind: 'bump', lost: true, name: p.name }; }
    const c = g.deck.pop(), from = g.pos; g.drawn++; p.cards++;
    let ok; if (hilo) { const a = g.piles[g.pos].r; ok = guess === 'higher' ? c.r > a : c.r < a; } else ok = (guess === 'red') === (c.s === 'H' || c.s === 'D');     // a tie is a miss
    g.last = { ok, card: c, from, by: p.name };
    const ev = { kind: 'bump', ok, card: c, stage: from, name: p.name, from };
    if (ok) {
      p.correct++;
      if (from === N - 1) { p.done = true; g.won = true; g.over = true; g.phase = 'over'; g.finish = c; ev.finished = true; ev.ride = p.cards; ev.cardsUsed = g.drawn; ev.to = N; }
      else { g.piles[from] = c; g.pos++; ev.to = g.pos; if ((g.down || []).includes(g.pos)) ev.landedBump = true; }      // right: the drawn card is placed on the pile you are on, then you move right onto the next dealt pile
    } else {
      p.wrong++; const to = Math.max(0, from - 1), bump = BUMPS.includes(to); g.pos = to;
      const n = bump ? 6 : 3, d = n / COUNTS_PER_DRINK; g.pending = { drinks: d, n, why: bump ? 'bump' : 'wrong' };      // a wrong guess is a 3 count, a wrong guess that drops you back onto a bump is a 6 count ev.drinks = d; ev.bump = bump; ev.to = to;
    }
    return ev;
  },
  countDone(g, name) {
    const p = Bump.actor(g); if (!g.pending || !p || p.name !== name) return { kind: 'error' };
    g.pending = null; if (!g.deck.length && !g.over) Bump._lose(g); return { kind: 'counted', name };
  },
  onLeave(g, name) {
    const p = g.players.find(x => x.name === name); if (!p) return; p.left = true;
    if (!g.over) { g.pending = null; g.over = true; g.phase = 'over'; g.won = false; }
  },
  view(g) { const { deck, ...rest } = g; const o = JSON.parse(JSON.stringify(rest)); o.left = deck.length; (g.down || []).forEach(i => { o.piles[i] = { down: true }; }); return o; }
};
module.exports = { Bump };
