'use strict';
/* Poker engine (server-authoritative): Caribbean-style Texas hold'em against the house, no betting rounds.
   Each player gets 2 hidden cards, the house gets 2, 5 shared board cards. Fold before the flop (0.75x the bet) or after it (1.00x),
   or stay and go to showdown. Lose to the house = bet x the multiplier of the hand that beat you. Win = 1 drink. Tie = push. */
const SEC_PER_DRINK = 2;
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const makeDeck = () => { const d = []; for (const s of 'SHDC') for (let r = 2; r <= 14; r++) d.push({ r, s }); return shuffle(d); };
const counts = (drinks, countSec) => Math.max(1, Math.round(drinks * SEC_PER_DRINK / countSec));
const HAND_NAMES = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush', 'Royal straight flush'];
const MULT = [0.75, 1, 1.5, 2.5, 3.25, 4.5, 5.25, 6, 9, 12];      // full house isn't on the sketch — slotted between flush and quads
const PEN = 0.57;                                   // every penalty (fold or loss) is scaled by this
const FOLD = { pre: 0.75, flop: 1, turn: MULT[1], river: 1.3 };     // folding after the 4th card costs exactly what losing to a pair does   // folding later costs a little more each street
const RAISE = { flop: 1.5, turn: 2, river: 1.3 };   // flop: 1.5x · turn: up to 2x total · river: 1.3x only if you haven't raised yet
const PHASES = ['pre', 'flop', 'turn', 'river'], SHOWN = { pre: 0, flop: 3, turn: 4, river: 5 };
const WIN_DRINKS = 0, DRAW_COUNTS = 3;   // winning costs nothing; a solo draw is a flat 3 count

function eval5(cs) {
  const rs = cs.map(c => c.r).sort((a, b) => b - a), flush = cs.every(c => c.s === cs[0].s);
  const cnt = {}; rs.forEach(r => cnt[r] = (cnt[r] || 0) + 1);
  const groups = Object.keys(cnt).map(Number).sort((a, b) => cnt[b] - cnt[a] || b - a);
  let hi = 0; const uniq = [...new Set(rs)];
  if (uniq.length === 5) { if (rs[0] - rs[4] === 4) hi = rs[0]; else if (rs[0] === 14 && rs[1] === 5 && rs[4] === 2) hi = 5; }
  const shape = groups.map(g => cnt[g]).join('');
  if (hi && flush) return hi === 14 ? [9] : [8, hi];
  if (shape === '41') return [7, ...groups];
  if (shape === '32') return [6, ...groups];
  if (flush) return [5, ...rs];
  if (hi) return [4, hi];
  if (shape === '311') return [3, ...groups];
  if (shape === '221') return [2, ...groups];
  if (shape === '2111') return [1, ...groups];
  return [0, ...rs];
}
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; };
function best7(cards) {
  let best = null;
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    const h = eval5(cards.filter((_, k) => k !== i && k !== j));
    if (!best || cmp(h, best) > 0) best = h;
  }
  return best;
}

const Poker = {
  HAND_NAMES, MULT, eval5, best7, cmp,
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  clampBet(v) { v = Math.round(+v); return isFinite(v) ? Math.max(1, Math.min(10, v)) : 3; },
  create(players, opts) {
    const g = { kind: 'poker', solo: true, house: players.length === 1, opts: { bet: Poker.clampBet(opts && opts.bet), countSec: Poker.clampSec(opts && opts.countSec) },
      players: players.map(p => ({ id: p.id, name: p.name, left: false, hole: [], in: false, dec: null, foldAt: null, hands: 0, wins: 0, folds: 0, total: 0, mult: 1 })),
      turn: 0, phase: 'pre', board: [], dealer: [], deck: [], hand: 0, pending: [], res: null, over: false, evSeq: 0 };
    Poker.deal(g); return g;
  },
  deal(g) {
    g.deck = makeDeck(); g.hand++; g.phase = 'pre'; g.shown = 0; g.res = null; g.pending = [];
    g.board = g.deck.splice(0, 5); g.dealer = g.deck.splice(0, 2);
    g.players.forEach(p => { p.dec = null; p.foldAt = null; p.mult = 1; if (p.left) { p.in = false; p.hole = []; return; } p.hole = g.deck.splice(0, 2); p.in = true; p.hands++; });
    const i = g.players.findIndex(p => p.in);
    if (i < 0) { g.over = true; g.phase = 'over'; return; }
    g.turn = i;
  },
  actor(g) { return g.players[g.turn]; },
  /* the multiplier a raise would set right now (0 = not allowed) */
  raiseOf(g, p) { const m = RAISE[g.phase]; if (!m || !p || !p.in) return 0; if (g.phase === 'river') return p.mult === 1 ? m : 0; return p.mult < m ? m : 0; },
  _advance(g) {
    const act = g.players.filter(p => p.in), und = act.filter(p => p.dec === null);
    if (und.length) { g.turn = g.players.indexOf(und[0]); return; }
    const ni = PHASES.indexOf(g.phase) + 1;
    if (act.length && ni < PHASES.length) { g.phase = PHASES[ni]; g.shown = SHOWN[g.phase]; act.forEach(p => p.dec = null); g.turn = g.players.indexOf(act[0]); return; }
    Poker._settle(g);
  },
  decide(g, name, choice) {
    const p = Poker.actor(g);
    if (g.over || !p || p.name !== name || !p.in || !PHASES.includes(g.phase) || !['stay', 'fold', 'raise'].includes(choice)) return { kind: 'error' };
    if (choice === 'raise') { const m = Poker.raiseOf(g, p); if (!m) return { kind: 'error' }; p.mult = m; choice = 'stay'; }
    p.dec = choice;
    if (choice === 'fold') { p.in = false; p.foldAt = g.phase; p.folds++; }
    const ev = { kind: 'decide', name, choice, phase: g.phase }; Poker._advance(g); return ev;
  },
  _settle(g) {
    const stayers = g.players.filter(p => p.in), show = stayers.length > 0; if (show) g.shown = 5;
    const dealerHand = show && g.house ? best7(g.dealer.concat(g.board)) : null, rows = [], hands = {};
    let top = dealerHand, tied = 1, topBy = 'the house';       // the house only plays in a one-player game; otherwise it's player vs player       // best hand overall (house included) sets everyone else's penalty
    stayers.forEach(p => { hands[p.name] = best7(p.hole.concat(g.board)); });
    stayers.forEach(p => { const c = top ? cmp(hands[p.name], top) : 1; if (c > 0) { top = hands[p.name]; tied = 1; topBy = '@' + p.name; } else if (c === 0) { tied++; topBy += ' & @' + p.name; } });
    g.players.forEach(p => {
      if (p.hole.length === 0 || (p.left && !p.foldAt && !p.in)) return;
      if (p.foldAt) { const d = g.opts.bet * PEN * FOLD[p.foldAt] * p.mult; rows.push({ name: p.name, kind: 'fold', foldAt: p.foldAt, drinks: d, rx: p.mult }); return; }
      if (!p.in) return;
      const h = hands[p.name], c = cmp(h, top);
      if (g.house && dealerHand[0] === 0) { const cd = cmp(h, dealerHand);          // the house needs at least a pair to win: with only a high card it can't beat you, it can only draw
        if (cd > 0) { p.wins++; rows.push({ name: p.name, kind: 'win', hand: HAND_NAMES[h[0]], drinks: 0 }); }
        else if (cd === 0) rows.push({ name: p.name, kind: 'push', hand: HAND_NAMES[h[0]], drinks: 0 });
        else rows.push({ name: p.name, kind: 'draw', hand: HAND_NAMES[h[0]], drinks: DRAW_COUNTS * g.opts.countSec / SEC_PER_DRINK });
        return;
      }
      if (c === 0) { if (tied === 1) { p.wins++; rows.push({ name: p.name, kind: 'win', hand: HAND_NAMES[h[0]], drinks: WIN_DRINKS }); } else rows.push({ name: p.name, kind: 'push', hand: HAND_NAMES[h[0]], drinks: 0 }); }
      else rows.push({ name: p.name, kind: 'lose', hand: HAND_NAMES[h[0]], by: topBy, mult: MULT[top[0]], rx: p.mult, drinks: g.opts.bet * PEN * MULT[top[0]] * p.mult });
    });
    rows.forEach(r => { r.drinks = Math.round(r.drinks * 1000) / 1000; const p = g.players.find(x => x.name === r.name); p.total = Math.round((p.total + r.drinks) * 100) / 100; });
    g.res = { show, dealerHand: dealerHand ? HAND_NAMES[dealerHand[0]] : null, topHand: show ? HAND_NAMES[top[0]] : null, topBy: show ? topBy : null, rows };
    g.pending = rows.filter(r => r.drinks > 0).map(r => ({ name: r.name, drinks: r.drinks, n: counts(r.drinks, g.opts.countSec) }));
    g.phase = g.pending.length ? 'settle' : 'done';
  },
  countDone(g, name) {
    const i = g.pending.findIndex(x => x.name === name); if (g.phase !== 'settle' || i < 0) return { kind: 'error' };
    g.pending.splice(i, 1); if (!g.pending.length) g.phase = 'done'; return { kind: 'counted', name };
  },
  next(g) { if (g.phase !== 'done' || g.over) return { kind: 'error' }; Poker.deal(g); return { kind: 'deal' }; },
  end(g) { if (g.over) return { kind: 'error' }; g.over = true; g.phase = 'over'; g.pending = []; return { kind: 'end' }; },
  onLeave(g, name) {
    const p = g.players.find(x => x.name === name); if (!p) return; const wasIn = p.in; p.left = true; p.in = false;
    if (PHASES.includes(g.phase)) { if (wasIn) { p.dec = 'fold'; } if (g.players.every(x => x.left)) { g.over = true; g.phase = 'over'; } else Poker._advance(g); }
    else if (g.phase === 'settle') { g.pending = g.pending.filter(x => x.name !== name); if (!g.pending.length) g.phase = 'done'; }
    if (g.players.every(x => x.left)) { g.over = true; g.phase = 'over'; }
  },
  /* vis = names whose hole cards this viewer may see (themselves, plus test seats for the host) */
  view(g, vis) {
    vis = vis || [];
    const showdown = !!(g.res && g.res.show);
    const out = { kind: 'poker', solo: true, opts: g.opts, turn: g.turn, phase: g.phase, hand: g.hand, over: g.over, evSeq: g.evSeq, res: g.res, pending: g.pending,
      house: !!g.house, board: g.board.slice(0, showdown ? 5 : g.shown), fold: FOLD, raise: RAISE, mults: MULT, handNames: HAND_NAMES, dealer: (showdown && g.house) ? g.dealer : [], showdown,
      players: g.players.map(p => ({ id: p.id, name: p.name, left: p.left, in: p.in, dec: p.dec, foldAt: p.foldAt, mult: p.mult, canRaise: Poker.raiseOf(g, p), hands: p.hands, wins: p.wins, folds: p.folds, total: p.total,
        dealt: p.hole.length > 0, hole: (vis.includes(p.name) || (showdown && p.in)) ? p.hole : [] })) };
    return JSON.parse(JSON.stringify(out));
  }
};
module.exports = { Poker };
