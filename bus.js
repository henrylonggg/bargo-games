'use strict';
/* Ride the Bus engine (server-authoritative). Four guesses in a row: color → higher/lower → inside/outside → suit.
   A wrong guess means drinking (½ a drink at stage 1 … 2 at stage 4, 2 s each) and starting again. One player is fine. */
const SEC_PER_DRINK = 2;
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const makeDeck = () => { const d = []; for (const s of 'SHDC') for (let r = 2; r <= 14; r++) d.push({ r, s }); return shuffle(d); };
const counts = (drinks, countSec) => Math.max(1, Math.ceil(drinks * SEC_PER_DRINK / countSec));
const STAGES = [['red', 'black'], ['higher', 'lower'], ['inside', 'outside'], ['S', 'H', 'D', 'C']];

const Bus = {
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  create(players, opts) {
    return { kind: 'bus', solo: false, opts: { countSec: Bus.clampSec(opts && opts.countSec) }, players: players.map(p => ({ id: p.id, name: p.name, left: false, done: false, cards: 0, wrong: 0, correct: 0 })),
      turn: 0, stage: 0, cards: [], pending: null, last: null, deck: makeDeck(), over: false, evSeq: 0, phase: 'ride' };
  },
  actor(g) { return g.players[g.turn]; },
  sk(g, j) { const m = g.skip, p = g.players[j]; if (m && m[p.name] > 0) { m[p.name]--; (g.skipLog = g.skipLog || []).push(p.name); return true; } return false; },
  _next(g) {
    const n = g.players.length; g.stage = 0; g.cards = [];
    for (let i = 1; i <= n; i++) { const j = (g.turn + i) % n, p = g.players[j]; if (!p.left && !p.done && !Bus.sk(g, j)) { g.turn = j; return; } }
    g.over = true; g.phase = 'over';
  },
  guess(g, guess) {
    const p = Bus.actor(g); if (g.over || g.pending || !p || p.left || p.done) return { kind: 'error' };
    const st = g.stage; if (!STAGES[st].includes(guess)) return { kind: 'error' };
    if (!g.deck.length) g.deck = makeDeck().filter(x => !g.cards.some(y => y.r === x.r && y.s === x.s));   // use all 52 before reshuffling (keeping this ride's face-up cards out)
    const c = g.deck.pop(); let ok;
    if (st === 0) ok = (guess === 'red') === (c.s === 'H' || c.s === 'D');
    else if (st === 1) { const a = g.cards[0].r; ok = guess === 'higher' ? c.r > a : c.r < a; }               // a tie is a miss
    else if (st === 2) { const lo = Math.min(g.cards[0].r, g.cards[1].r), hi = Math.max(g.cards[0].r, g.cards[1].r); ok = guess === 'inside' ? (c.r > lo && c.r < hi) : (c.r < lo || c.r > hi); }
    else ok = c.s === guess;
    p.cards++; g.cards.push(c); g.last = { ok, card: c, stage: st, by: p.name };
    const ev = { kind: 'bus', ok, card: c, stage: st, name: p.name };
    if (ok) p.correct++; else p.wrong++;
    if (!ok) { const d = (st + 1) / 2; g.pending = { drinks: d, n: counts(d, g.opts.countSec) }; ev.drinks = d; }
    else if (st === 3) { p.done = true; ev.finished = true; ev.ride = p.cards; Bus._next(g); ev.to = g.over ? null : Bus.actor(g).name; }
    else g.stage++;
    return ev;
  },
  countDone(g, name) {
    const p = Bus.actor(g); if (!g.pending || !p || p.name !== name) return { kind: 'error' };
    g.pending = null; g.cards = []; g.stage = 0; return { kind: 'counted', name };
  },
  onLeave(g, name) {
    const p = g.players.find(x => x.name === name); if (!p) return; p.left = true;
    if (Bus.actor(g) === p && !g.over) { g.pending = null; Bus._next(g); }
    if (g.players.every(x => x.left || x.done)) { g.over = true; g.phase = 'over'; }
  },
  view(g) { const { deck, ...rest } = g; return JSON.parse(JSON.stringify(rest)); }
};
module.exports = { Bus };
