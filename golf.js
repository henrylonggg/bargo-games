'use strict';
/* Golf engine (server-authoritative). Face-down cards never leave the server except to their owner (peek). */
const RULES = {
  redq:  'Red Queens are −1',
  jack0: 'Jacks are worth 0',
  sev3:  'Lucky 7s are −3',
  ten0:  '10s are worth 0',
  king2: 'Kings are −2',
  ace1:  'Aces are −1',
  two2:  'Deuces (2s) are −2',
  clubs0:'Clubs are worth 0'
};
const BASELINE = 2;                 // "1st place = 2": everyone else drinks their score minus this
const SIZES = { 3: 3, 4: 4, 5: 5 };

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function makeDeck() { const d = []; for (const s of 'SHDC') for (let r = 2; r <= 14; r++) d.push({ r, s }); return shuffle(d); }

function value(c, rule) {           // A=1 K=0 Q♦=−1 Q♠=−2 other Q=10 J=10, number cards face value
  if (rule === 'clubs0' && c.s === 'C') return 0;
  if (c.r === 14) return rule === 'ace1' ? -1 : 1;
  if (c.r === 13) return rule === 'king2' ? -2 : 0;
  if (c.r === 12) return c.s === 'D' ? -1 : c.s === 'S' ? -2 : (rule === 'redq' && c.s === 'H') ? -1 : 10;
  if (c.r === 11) return rule === 'jack0' ? 0 : 10;
  if (c.r === 10 && rule === 'ten0') return 0;
  if (c.r === 7 && rule === 'sev3') return -3;
  if (c.r === 2 && rule === 'two2') return -2;
  return c.r;
}

function parsFor(n) {               // 9 holes = 2 par 3s, 2 par 5s, 5 par 4s (scaled for other lengths)
  const k = Math.max(1, Math.round(2 * n / 9)), a = [];
  for (let i = 0; i < k; i++) a.push(3, 5);
  while (a.length < n) a.push(4);
  return shuffle(a.slice(0, n));
}

const Golf = {
  RULES, BASELINE, value,
  clampHoles(v) { v = +v; return [3, 6, 9, 18].includes(v) ? v : 9; },
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  create(players, opts) {
    const holes = Golf.clampHoles(opts && opts.holes);
    const g = { kind: 'golf', players: players.map(p => ({ id: p.id, name: p.name, count: 0, nums: 0, beers: 0, left: false })),
      opts: { holes, countSec: Golf.clampSec(opts && opts.countSec) }, pars: parsFor(holes), hole: 0, rule: null, card: [], turn: 0,
      phase: 'play', over: false, evSeq: 0, hands: {}, peeked: {}, drawn: null, knock: null, done: {}, picker: null, starter: 0 };
    Golf.startHole(g); return g;
  },
  active(g) { return g.players.filter(p => !p.left); },
  startHole(g) {
    const par = g.pars[g.hole], n = g.players.length;
    g.deck = makeDeck(); g.discard = []; g.hands = {}; g.peeked = {}; g.drawn = null; g.knock = null; g.done = {}; g.picker = null; g.phase = 'play';
    for (const p of g.players) if (!p.left) g.hands[p.name] = Array.from({ length: SIZES[par] }, () => ({ c: g.deck.pop(), up: false }));
    g.discard.push(g.deck.pop());
    let t = g.hole % n; for (let i = 0; i < n && g.players[t].left; i++) t = (t + 1) % n;
    g.turn = t; g.holeStart = Date.now();
  },
  actor(g) { return g.players[g.turn]; },
  peek(g, name) {                    // the two bottom cards of your own hand, once per hole, right as it starts
    const h = g.hands[name]; if (!h || g.phase !== 'play' || g.peeked[name] || Date.now() - g.holeStart > 25000) return null;
    g.peeked[name] = true; return h.slice(-2).map(x => ({ r: x.c.r, s: x.c.s, v: value(x.c, g.rule) }));
  },
  _draw(g) {
    return g.deck.pop();
  },
  draw(g, from) {
    if (g.phase !== 'play' || g.drawn) return { kind: 'error' };
    if (from === 'discard') { if (!g.discard.length) return { kind: 'error' }; g.drawn = { card: g.discard.pop(), from: 'discard' }; }
    else { if (!g.deck.length) return { kind: 'error' }; g.drawn = { card: Golf._draw(g), from: 'deck' }; }
    return { kind: 'draw', from: g.drawn.from, card: g.drawn.card };
  },
  swap(g, idx) {
    const a = Golf.actor(g), h = g.hands[a.name];
    if (g.phase !== 'play' || !g.drawn || !h || !h[idx]) return { kind: 'error' };
    const old = h[idx].c; h[idx] = { c: g.drawn.card, up: false }; g.discard.push(old); g.drawn = null;
    return Golf._end(g, { kind: 'swap', idx, out: old });
  },
  discard(g) {                       // a card drawn from the deck can simply be thrown back — nothing is flipped, cards stay hidden
    if (g.phase !== 'play' || !g.drawn || g.drawn.from !== 'deck') return { kind: 'error' };
    g.discard.push(g.drawn.card); g.drawn = null;
    return Golf._end(g, { kind: 'discard' });
  },
  knock(g) {
    if (g.phase !== 'play' || g.drawn || g.knock) return { kind: 'error' };
    return Golf._end(g, { kind: 'knock' }, true);
  },
  _setKnock(g) { const me = Golf.actor(g).name; g.knock = { by: me, left: Golf.active(g).map(p => p.name).filter(n => n !== me) }; },
  _end(g, ev, knocking) {            // finish the current turn: maybe start the last round, maybe end the hole
    const a = Golf.actor(g), h = g.hands[a.name];
    if (!g.knock && knocking) { Golf._setKnock(g); ev.knocked = true; }
    else if (g.knock) g.knock.left = g.knock.left.filter(n => n !== a.name);
    if (g.knock && !g.knock.left.length) return Golf.endHole(g, ev);
    if (!g.deck.length) { ev.empty = true; return Golf.endHole(g, ev); }       // the draw pile ran out: hole over
    Golf.next(g); ev.to = Golf.actor(g).name; return ev;
  },
  next(g) { const n = g.players.length; for (let i = 1; i <= n; i++) { const j = (g.turn + i) % n; if (!g.players[j].left && !Golf.sk(g, j)) { g.turn = j; return; } } },
  sk(g, j) { const m = g.skip, p = g.players[j]; if (m && m[p.name] > 0) { m[p.name]--; (g.skipLog = g.skipLog || []).push(p.name); return true; } return false; },
  endHole(g, ev) {
    const sc = {}, rows = {};
    for (const p of g.players) { const h = g.hands[p.name]; if (!h) continue; h.forEach(x => { x.up = true; }); sc[p.name] = h.reduce((s, x) => s + value(x.c, g.rule), 0); }
    const live = Golf.active(g).map(p => p.name), best = Math.min(...live.map(n => sc[n]));
    for (const n of Object.keys(sc)) {
      const win = live.includes(n) && sc[n] === best, p = g.players.find(x => x.name === n);
      const drinks = (!live.includes(n) || win) ? 0 : Math.max(0, sc[n] - best), eq = drinks * (g.opts.countSec / 0.75);
      rows[n] = { score: sc[n], best, drinks, win, hand: g.hands[n].map(x => ({ r: x.c.r, s: x.c.s, v: value(x.c, g.rule) })), par: g.pars[g.hole], left: !!p.left };
      p.nums += drinks; p.count += eq; rows[n].eq = eq; g.done[n] = drinks === 0;
    }
    g.card.push({ hole: g.hole, par: g.pars[g.hole], rule: g.rule, rows }); g.phase = 'results'; g.drawn = null;
    ev.kind = 'hole'; ev.hole = g.hole; return ev;
  },
  countDone(g, name) { if (g.phase !== 'results') return { kind: 'error' }; g.done[name] = true; return { kind: 'counted', name }; },
  allDone(g) { return Object.keys(g.hands).every(n => g.done[n] || (g.players.find(p => p.name === n) || {}).left); },
  leader(g) {                        // lowest total over the last (up to) 3 holes — not the overall leader
    const last = g.card.slice(-3), tot = {};
    for (const p of Golf.active(g)) tot[p.name] = last.reduce((s, h) => s + ((h.rows[p.name] || {}).score || 0), 0);
    const best = Math.min(...Object.values(tot)); return Object.keys(tot).find(n => tot[n] === best);
  },
  advance(g) {                       // from the results screen to the next hole / rule pick / game over
    if (g.phase !== 'results' || !Golf.allDone(g)) return { kind: 'error' };
    g.hole++;
    if (g.hole >= g.opts.holes) { g.over = true; g.phase = 'over'; return { kind: 'over' }; }
    Golf.startHole(g); return { kind: 'hole-start' };
  },
  setRule(g, id) {
    if (g.phase !== 'rule') return { kind: 'error' };
    if (id && !RULES[id]) return { kind: 'error' };
    if (id) g.rule = id;
    Golf.startHole(g); return { kind: 'rule', rule: g.rule };
  },
  onLeave(g, name) {                 // someone left mid-game: keep their stats, never let them block the table
    const p = g.players.find(x => x.name === name); if (!p) return;
    p.left = true;
    if (g.phase === 'play') {
      if (g.knock) g.knock.left = g.knock.left.filter(n => n !== name);
      if (Golf.actor(g) === p) { if (g.drawn) { g.discard.push(g.drawn.card); g.drawn = null; } if (g.knock && !g.knock.left.length) Golf.endHole(g, {}); else Golf.next(g); }
      else if (g.knock && !g.knock.left.length) Golf.endHole(g, {});
      if (g.phase === 'play' && !Golf.active(g).length) g.over = true;
    } else if (g.phase === 'results') { g.done[name] = true; }
    else if (g.phase === 'rule' && g.picker === name) { g.picker = Golf.leader(g); }
  },
  progress(g) { if (g.over) return 1; return Math.min(1, g.card.length / g.opts.holes); },
  view(g, vis) {                     // what this viewer may see: face-up cards, the top discard, and the card drawn from the deck only if it's theirs
    const { deck, discard, hands, peeked, ...rest } = g, v = JSON.parse(JSON.stringify(rest));
    v.deckN = deck.length; v.top = discard.length ? Object.assign({ v: value(discard[discard.length - 1], g.rule) }, discard[discard.length - 1]) : null;
    if (v.drawn) {
      const mine = !vis || vis.includes(Golf.actor(g) && Golf.actor(g).name);
      if (v.drawn.from === 'deck' && !mine) v.drawn.card = null; else v.drawn.card.v = value(g.drawn.card, g.rule);
    }
    if (v.ev && v.ev.kind === 'draw' && v.ev.from === 'deck' && !(!vis || vis.includes(v.ev.actor))) delete v.ev.card;
    v.hands = {};
    for (const n of Object.keys(hands)) v.hands[n] = hands[n].map(x => x.up ? { up: true, r: x.c.r, s: x.c.s, v: value(x.c, g.rule) } : { up: false });
    v.peeked = Object.keys(peeked).length;
    return v;
  }
};
module.exports = { Golf };
