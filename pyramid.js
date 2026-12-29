'use strict';
/* Pyramid engine (server-authoritative). Hands and the face-down pile never leave the server except to their owner (op 'hand').
   Flow per pyramid card: claim (place matching cards, or bluff) → call (challenge placements) → count (drinks) → next card.
   After the last card, whoever holds the most cards rides the bus. Nothing here is saved to player stats. */
const SEC_PER_DRINK = 2, BLUFF_DRINKS = 3;
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const makeDeck = (copies = 1) => { const d = []; for (let k = 0; k < copies; k++) for (const s of 'SHDC') for (let r = 2; r <= 14; r++) d.push({ r, s }); return shuffle(d); };
const counts = (drinks, countSec) => Math.max(1, Math.ceil(drinks * SEC_PER_DRINK / countSec));
const red = c => c.s === 'H' || c.s === 'D';

const Pyramid = {
  SEC_PER_DRINK, BLUFF_DRINKS,
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  create(players, opts) {
    const levels = 5, need = 15;                                             // two decks, a 5-row pyramid
    const want = [6, 8, 10, 12].includes(+(opts && opts.hand)) ? +opts.hand : 8;
    const hand = Math.max(2, Math.min(want, Math.floor((104 - need) / Math.max(1, players.length))));
    const deck = makeDeck(2), pyr = [];
    for (let row = 0; row < levels; row++) for (let col = 0; col < levels - row; col++) pyr.push({ c: deck.pop(), row, col, drinks: row + 1, up: false });
    const g = { kind: 'pyramid', solo: true, opts: { levels, hand, countSec: Pyramid.clampSec(opts && opts.countSec) },
      players: players.map(p => ({ id: p.id, name: p.name, left: false, hand: Array.from({ length: hand }, () => deck.pop()) })),
      pyr, idx: -1, phase: 'claim', claims: {}, calls: {}, pile: [], res: null, owes: [], over: false, evSeq: 0, bus: null, turn: 0 };
    Pyramid._flip(g); return g;
  },
  active(g) { return g.players.filter(p => !p.left); },
  leftOf(g, name) { const n = g.players.length; let i = g.players.findIndex(p => p.name === name); for (let k = 1; k <= n; k++) { const q = g.players[(i + k) % n]; if (!q.left) return q.name; } return name; },
  _flip(g) {
    g.idx++; g.pyr[g.idx].up = true; g.phase = 'claim'; g.claims = {}; g.calls = {}; g.pile = []; g.res = null; g.owes = [];
    for (const p of Pyramid.active(g)) if (!p.hand.length) g.claims[p.name] = null;
    Pyramid._checkClaims(g);
  },
  place(g, name, idxs) {
    const p = g.players.find(x => x.name === name);
    if (g.phase !== 'claim' || !p || p.left || name in g.claims || !Array.isArray(idxs)) return { kind: 'error' };
    const u = [...new Set(idxs.map(Number))].filter(i => Number.isInteger(i) && i >= 0 && i < p.hand.length);
    if (!u.length || u.length !== idxs.length || u.length > 7) return { kind: 'error' };       // up to 7 of a kind (two decks hold 8 of each rank)
    u.sort((a, b) => b - a); const cards = u.map(i => p.hand.splice(i, 1)[0]);
    g.claims[name] = { n: cards.length, cards }; cards.forEach(c => g.pile.push({ by: name, c }));
    const ev = { kind: 'place', name, n: cards.length }; Pyramid._checkClaims(g, ev); return ev;
  },
  pass(g, name) {
    const p = g.players.find(x => x.name === name);
    if (g.phase !== 'claim' || !p || p.left || name in g.claims) return { kind: 'error' };
    g.claims[name] = null; const ev = { kind: 'pass', name }; Pyramid._checkClaims(g, ev); return ev;
  },
  _checkClaims(g, ev) {
    if (g.phase !== 'claim' || !Pyramid.active(g).every(p => p.name in g.claims)) return;
    const placers = Object.keys(g.claims).filter(n => g.claims[n]);
    if (!placers.length) { if (ev) ev.skipped = true; return Pyramid._advance(g); }
    g.phase = 'call'; g.calls = {};
    for (const p of Pyramid.active(g)) if (!placers.some(n => n !== p.name)) g.calls[p.name] = [];     // nothing of anyone else's to challenge
    Pyramid._checkCalls(g, ev);
  },
  call(g, name, targets) {
    const p = g.players.find(x => x.name === name);
    if (g.phase !== 'call' || !p || p.left || name in g.calls || !Array.isArray(targets)) return { kind: 'error' };
    const t = [...new Set(targets.map(String))].filter(n => n !== name && g.claims[n]);
    g.calls[name] = t; const ev = { kind: 'call', name, n: t.length }; Pyramid._checkCalls(g, ev); return ev;
  },
  _checkCalls(g, ev) { if (g.phase === 'call' && Pyramid.active(g).every(p => p.name in g.calls)) { Pyramid._resolve(g, ev || {}); } },
  _resolve(g, ev) {
    const card = g.pyr[g.idx], R = card.c.r, D = card.drinks, owes = {}, rows = [], add = (n, d) => { owes[n] = (owes[n] || 0) + d; };
    const order = g.players.map(p => p.name).filter(n => g.claims[n]);
    let pileCards = g.pile.map(x => x.c);
    for (const n of order) {
      const cl = g.claims[n], bluff = cl.cards.some(c => c.r !== R), callers = Object.keys(g.calls).filter(k => (g.calls[k] || []).includes(n));
      const row = { by: n, n: cl.n, cards: cl.cards.map(c => ({ r: c.r, s: c.s })), bluff, callers, caught: false, to: Pyramid.leftOf(g, n), drinks: D * cl.n, wrong: [] };
      if (callers.length && bluff) { row.caught = true; row.drinks = 0; add(n, BLUFF_DRINKS); const p = g.players.find(x => x.name === n); row.took = pileCards.length; p.hand.push(...pileCards); pileCards = []; }
      else { if (callers.length) { row.wrong = callers; callers.forEach(k => add(k, BLUFF_DRINKS)); } add(row.to, row.drinks); }
      rows.push(row);
    }
    g.res = { drinks: D, rank: R, rows }; g.pile = [];
    g.owes = Object.keys(owes).filter(n => owes[n] > 0).map(n => ({ name: n, drinks: owes[n], n: counts(owes[n], g.opts.countSec), done: !!(g.players.find(p => p.name === n) || {}).left }));
    g.phase = 'count'; ev.kind = ev.kind || 'resolve'; ev.resolved = true; Pyramid._maybeAdvance(g);
  },
  countDone(g, name) {
    if (g.phase === 'bus') {
      const b = g.bus; if (!b || !b.pending || b.riders[b.ri] !== name) return { kind: 'error' };
      b.pending = null; b.cards = []; b.stage = 0; return { kind: 'counted', name };
    }
    const it = g.phase === 'count' && g.owes.find(x => x.name === name && !x.done); if (!it) return { kind: 'error' };
    it.done = true; Pyramid._maybeAdvance(g); return { kind: 'counted', name };
  },
  _maybeAdvance(g) { if (g.phase === 'count' && g.owes.every(x => x.done)) Pyramid._advance(g); },
  _advance(g) {
    if (g.idx + 1 < g.pyr.length) return Pyramid._flip(g);
    const act = Pyramid.active(g), mx = Math.max(0, ...act.map(p => p.hand.length));
    const riders = mx ? act.filter(p => p.hand.length === mx).map(p => p.name) : [];
    g.final = act.map(p => ({ name: p.name, n: p.hand.length }));
    if (!riders.length) { g.phase = 'over'; g.over = true; return; }
    g.phase = 'bus'; g.bus = { riders, ri: 0, stage: 0, cards: [], pending: null, done: [], deck: makeDeck(), last: null };
  },
  bus(g, name, guess) {
    const b = g.bus; if (g.phase !== 'bus' || !b || b.pending || b.riders[b.ri] !== name) return { kind: 'error' };
    const st = b.stage, valid = [['red', 'black'], ['higher', 'lower'], ['inside', 'outside'], ['S', 'H', 'D', 'C']][st];
    if (!valid.includes(guess)) return { kind: 'error' };
    if (b.deck.length < 6) b.deck = makeDeck();
    const c = b.deck.pop(); let ok;
    if (st === 0) ok = (guess === 'red') === red(c);
    else if (st === 1) { const a = b.cards[0].r; ok = guess === 'higher' ? c.r > a : c.r < a; }
    else if (st === 2) { const lo = Math.min(b.cards[0].r, b.cards[1].r), hi = Math.max(b.cards[0].r, b.cards[1].r); ok = guess === 'inside' ? (c.r > lo && c.r < hi) : (c.r < lo || c.r > hi); }
    else ok = c.s === guess;
    b.cards.push(c); b.last = { ok, card: c, stage: st };
    const ev = { kind: 'bus', ok, card: c, stage: st, name };
    if (!ok) { const d = st + 1; b.pending = { drinks: d, n: counts(d, g.opts.countSec) }; }
    else if (st === 3) { b.done.push(name); b.ri++; b.stage = 0; b.cards = []; ev.finished = true; if (b.ri >= b.riders.length) { g.phase = 'over'; g.over = true; } }
    else b.stage++;
    return ev;
  },
  onLeave(g, name) {
    const p = g.players.find(x => x.name === name); if (!p) return; p.left = true; p.hand = [];
    if (g.phase === 'claim') { if (!(name in g.claims)) g.claims[name] = null; Pyramid._checkClaims(g); }
    else if (g.phase === 'call') { if (!(name in g.calls)) g.calls[name] = []; Pyramid._checkCalls(g); }
    else if (g.phase === 'count') { g.owes.forEach(x => { if (x.name === name) x.done = true; }); Pyramid._maybeAdvance(g); }
    else if (g.phase === 'bus') { const b = g.bus; if (b.riders[b.ri] === name) { b.pending = null; b.cards = []; b.stage = 0; b.ri++; if (b.ri >= b.riders.length) { g.phase = 'over'; g.over = true; } } }
    if (!Pyramid.active(g).length) g.over = true;
  },
  hand(g, name) { const p = g.players.find(x => x.name === name); return p ? p.hand.map(c => ({ r: c.r, s: c.s })) : []; },
  view(g) {
    const { players, pyr, claims, pile, bus, ...rest } = g, v = JSON.parse(JSON.stringify(rest));
    v.players = players.map(p => ({ id: p.id, name: p.name, left: p.left, n: p.hand.length }));
    v.pyr = pyr.map(x => ({ row: x.row, col: x.col, drinks: x.drinks, up: x.up, r: x.up ? x.c.r : null, s: x.up ? x.c.s : null }));
    v.claims = {}; for (const k of Object.keys(claims)) v.claims[k] = claims[k] ? { n: claims[k].n } : null;
    v.pileN = pile.length; v.calls = {}; for (const k of Object.keys(g.calls)) v.calls[k] = true;       // who has answered — never who they called
    if (bus) { const { deck, ...b } = bus; v.bus = JSON.parse(JSON.stringify(b)); }
    if (v.res) v.res.rows.forEach(r => { if (!r.callers.length) { delete r.cards; delete r.bluff; } });      // an unchallenged placement stays a mystery
    return v;
  }
};
module.exports = { Pyramid };
