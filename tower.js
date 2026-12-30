'use strict';
/* Tipsy Tower engine (server-authoritative rules). The physics runs on the puller's phone; the server keeps the turn order,
   the hidden rule under every block, and who still owes a drink. Nothing here is ever saved to player stats. */
const SEC = { sip: 1, d1: 2, d2: 4, d3: 6, half: 20, full: 40 };           // seconds of drinking → converted to counts by the room's count speed
const AMT = { sip: 'a sip', d1: '1 drink', d2: '2 drinks', d3: '3 drinks', half: 'half a beer', full: 'a full beer' };
const NB = 54;

/* rule table: t = what the rule does, w = how common (weight) */
const R = [];
const add = (id, w, o) => R.push(Object.assign({ id, w }, o));
for (const [a, w] of [['d1', 6], ['d2', 5]]) add('you_' + a, w, { t: 'you', a, text: 'You drink ' + AMT[a] });
add('you_half', 0, { t: 'you', a: 'half', text: 'HALF A BEER — drink half of yours' });   // the only big one: exactly one on the tower
for (const [a, w] of [['d1', 3], ['d2', 3]]) { add('left_' + a, w, { t: 'left', a, text: 'Player to your left drinks ' + AMT[a] }); add('right_' + a, w, { t: 'right', a, text: 'Player to your right drinks ' + AMT[a] }); }
for (const [a, w] of [['d1', 2], ['d2', 3]]) add('across_' + a, w, { t: 'across', a, text: 'The player across from you drinks ' + AMT[a] });
for (const [a, w] of [['d1', 3], ['d2', 2]]) add('all_' + a, w, { t: 'all', a, text: 'Everybody drinks ' + AMT[a] });
for (const [a, w] of [['d1', 3], ['d2', 4]]) add('give_' + a, w, { t: 'give', a, text: 'Give out ' + AMT[a] + ' — you pick who' });
add('waterfall', 3, { t: 'waterfall', text: 'WATERFALL — everyone drinks together, you stop first' });
for (const [n, w] of [[4, 1], [5, 2], [6, 2], [7, 2], [8, 1]]) add('len' + n, w, { t: 'name', f: 'len', n, a: 'd2', text: n === 4 ? 'Usernames of 4 letters or fewer drink 2' : n === 8 ? 'Usernames of 8 letters or more drink 2' : 'Usernames exactly ' + n + ' letters long drink 2' });
add('vowel', 2, { t: 'name', f: 'vowel', a: 'd2', text: 'Usernames starting with a vowel drink 2' });
add('am', 2, { t: 'name', f: 'am', a: 'd2', text: 'Usernames starting A–M drink 2' });
add('nz', 2, { t: 'name', f: 'nz', a: 'd2', text: 'Usernames starting N–Z drink 2' });
add('fewest', 2, { t: 'name', f: 'fewest', a: 'd2', text: 'Whoever has drunk the least this game drinks 2' });
add('most', 2, { t: 'name', f: 'most', a: 'd1', text: 'Whoever has drunk the most this game takes a breather — everyone else drinks 1' });
add('thumb', 2, { t: 'text', text: 'THUMB MASTER — last one to put a thumb on the table drinks 2', a: 'd2' });
add('category', 2, { t: 'text', text: 'CATEGORIES — you pick one, go around; whoever fails drinks 2', a: 'd2' });
add('never', 1, { t: 'text', text: 'NEVER HAVE I EVER — you start; anyone who has, drinks 1', a: 'd1' });
const BYID = Object.fromEntries(R.map(r => [r.id, r]));
const WSUM = R.reduce((s, r) => s + r.w, 0);

function pickRule() { let x = Math.random() * WSUM; for (const r of R) { x -= r.w; if (x < 0) return r.id; } return R[R.length - 1].id; }
function makeRules(nc) {                     // the custom/blank tiles first, then every built-in rule once, then weighted random
  const a = []; for (let k = 0; k < nc; k++) a.push('cu' + k); R.forEach(r => a.length < NB && a.push(r.id)); while (a.length < NB) a.push(pickRule());
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, NB);
}
const counts = (sec, countSec) => Math.max(1, Math.ceil(sec / countSec));
const okPoses = p => Array.isArray(p) && p.length === NB && p.every(q => Array.isArray(q) && q.length === 7 && q.every(Number.isFinite));

const cleanText = t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 80);
const Tower = {
  RULES: R, BYID, cleanText, MAXC: 5,
  ruleFor(g, id) {                           // built-in rule, a written custom rule, or a still-blank tile
    if (id[0] === 'c' && id[1] === 'u') { const k = +id.slice(2), t = g.custom[k]; return t ? { id, t: 'text', text: t, custom: true } : { id, t: 'blank', text: 'BLANK TILE — write a new rule', k }; }
    return BYID[id];
  },
  clampSec(v) { v = +v; if (!isFinite(v) || v <= 0) return 0.75; return Math.round(Math.max(0.3, Math.min(2, v)) * 20) / 20; },
  create(players, opts) {
    const custom = (opts && Array.isArray(opts.custom) ? opts.custom : []).slice(0, 5).map(cleanText);
    return { kind: 'tower', custom, players: players.map(p => ({ id: p.id, name: p.name, left: false, drank: 0 })), opts: { countSec: Tower.clampSec(opts && opts.countSec), noDrink: !!(opts && opts.noDrink) },
      turn: 0, phase: 'pull', over: false, evSeq: 0, rules: makeRules(custom.length), known: {}, poses: null, sel: null, pulls: 0, fx: null, loser: null, fall: null, fxSeq: 0, solo: true };
  },
  active(g) { return g.players.filter(p => !p.left); },
  actor(g) { return g.players[g.turn]; },
  next(g) { const n = g.players.length; for (let i = 1; i <= n; i++) { const j = (g.turn + i) % n; if (!g.players[j].left) { g.turn = j; return; } } },
  select(g, id) { if (g.phase !== 'pull') return { kind: 'error' }; g.sel = (Number.isInteger(id) && id >= 0 && id < NB) ? id : null; return { kind: 'sel' }; },
  pose(g, poses) { if (g.phase !== 'pull' || !okPoses(poses)) return { kind: 'error' }; g.poses = poses; return { kind: 'pose' }; },
  pulled(g, id, poses) {                      // a block came out cleanly and went back on top → its rule fires
    if (g.phase !== 'pull' || !Number.isInteger(id) || id < 0 || id >= NB || !okPoses(poses)) return { kind: 'error' };
    if (g.opts.noDrink) {                      // drinking off: plain Jenga — the block goes back on top and the turn moves on
      const a0 = Tower.actor(g); g.poses = poses; g.sel = null; g.pulls++; g.fx = null; Tower.next(g);
      return { kind: 'pulled', block: id, rule: null, text: '', puller: a0.name, plain: true };
    }
    const a = Tower.actor(g), rule = Tower.ruleFor(g, g.rules[id]), act = Tower.active(g), names = act.map(p => p.name), n = names.length, i = names.indexOf(a.name);
    g.poses = poses; g.sel = null; g.pulls++; g.known[id] = g.rules[id];
    const items = [], push = (name, sec) => { const ex = items.find(x => x.name === name); if (ex) ex.sec += sec; else items.push({ name, sec, n: 0, done: false }); };
    let give = null, ack = false, note = null;
    const sec = rule.a ? SEC[rule.a] : 0;
    switch (rule.t) {
      case 'you': push(a.name, sec); break;
      case 'left': push(names[(i + 1) % n], sec); break;
      case 'right': push(names[(i - 1 + n) % n], sec); break;
      case 'across': push(n === 2 ? names[1 - i] : names[(i + Math.floor(n / 2)) % n], sec); break;
      case 'all': names.forEach(x => push(x, sec)); break;
      case 'give': give = { sec, label: AMT[rule.a] }; break;
      case 'waterfall': ack = true; note = 'Everyone drinks at once — nobody stops until the person before them stops. Tap Done when it’s over.'; break;
      case 'name': {
        const f = rule.f; let hit = [];
        if (f === 'len') hit = names.filter(x => rule.n === 4 ? x.length <= 4 : rule.n === 8 ? x.length >= 8 : x.length === rule.n);
        else if (f === 'vowel') hit = names.filter(x => 'aeiou'.includes(x[0].toLowerCase()));
        else if (f === 'am') hit = names.filter(x => /^[a-m]/i.test(x));
        else if (f === 'nz') hit = names.filter(x => /^[n-z]/i.test(x));
        else if (f === 'fewest') { const m = Math.min(...act.map(p => p.drank)); hit = act.filter(p => p.drank === m).map(p => p.name); }
        else if (f === 'most') { const m = Math.max(...act.map(p => p.drank)); const top = act.filter(p => p.drank === m).map(p => p.name); hit = names.filter(x => !(top.length < n && top.includes(x))); }
        hit.forEach(x => push(x, sec)); if (!hit.length) note = 'Nobody matches — lucky table.'; break; }
      case 'blank': break;
      case 'text': if (sec) { give = { sec, label: AMT[rule.a], loser: true }; note = 'Play it out, then pick whoever lost.'; } else ack = true; break;
    }
    items.forEach(it => { it.n = counts(it.sec, g.opts.countSec); });
    g.fxSeq++; g.fx = { id: g.fxSeq, puller: a.name, rule: rule.id, text: rule.text, kind: rule.t, block: id, items, give, ack, ackDone: false, note };
    if (rule.t === 'blank') { g.fx.write = true; g.fx.k = rule.k; g.fx.note = 'Nothing happens now — type a rule. It only takes effect when this tile is pulled again.'; }
    g.phase = 'fx'; Tower._maybeAdvance(g);
    return { kind: 'pulled', block: id, rule: rule.id, text: rule.text, puller: a.name };
  },
  give(g, name) {
    const f = g.fx; if (g.phase !== 'fx' || !f || !f.give) return { kind: 'error' };
    const p = Tower.active(g).find(x => x.name === name); if (!p) return { kind: 'error' };
    const sec = f.give.sec; f.items.push({ name, sec, n: counts(sec, g.opts.countSec), done: false }); f.give = null; Tower._maybeAdvance(g);
    return { kind: 'gave', name };
  },
  write(g, text) {
    const f = g.fx; text = cleanText(text); if (g.phase !== 'fx' || !f || !f.write || !text) return { kind: 'error' };
    g.custom[f.k] = text; f.write = false; g.lastWritten = f.k; Tower._maybeAdvance(g); return { kind: 'written', text };
  },
  ack(g) { const f = g.fx; if (g.phase !== 'fx' || !f || !f.ack) return { kind: 'error' }; f.ackDone = true; Tower._maybeAdvance(g); return { kind: 'ack' }; },
  countDone(g, name) {
    const f = g.fx, it = f && f.items.find(x => x.name === name && !x.done); if (g.phase !== 'fx' || !it) return { kind: 'error' };
    it.done = true; const p = g.players.find(x => x.name === name); if (p) p.drank += it.sec; Tower._maybeAdvance(g);
    return { kind: 'counted', name };
  },
  _settled(g) { const f = g.fx; return !f.write && !f.give && (!f.ack || f.ackDone) && f.items.every(x => x.done || (g.players.find(p => p.name === x.name) || {}).left); },
  _maybeAdvance(g) { if (g.phase === 'fx' && Tower._settled(g)) { g.fx.finished = true; g.lastFx = g.fx; g.fx = null; g.phase = 'pull'; Tower.next(g); g.sel = null; } },
  collapse(g, poses) {                        // the tower fell on the current player's pull: they finish their beer, game over
    if (g.phase !== 'pull' || !okPoses(poses)) return { kind: 'error' };
    const a = Tower.actor(g); g.fall = poses; g.poses = poses; g.loser = { name: a.name, n: g.opts.noDrink ? 0 : counts(SEC.half, g.opts.countSec), done: !!g.opts.noDrink };
    g.phase = 'over'; g.over = true; g.sel = null; return { kind: 'collapse', loser: a.name };
  },
  loserDone(g) { if (!g.loser) return { kind: 'error' }; g.loser.done = true; return { kind: 'counted', name: g.loser.name }; },
  onLeave(g, name) {
    const p = g.players.find(x => x.name === name); if (!p) return; p.left = true;
    if (g.phase === 'pull' && Tower.actor(g) === p) { g.sel = null; Tower.next(g); }
    else if (g.phase === 'fx') { if (g.fx.puller === name) { g.fx.ack = false; if (g.fx.write) { g.fx.write = false; } } if (g.fx.give && g.fx.puller === name) g.fx.give = null; Tower._maybeAdvance(g); }
    if (!Tower.active(g).length) g.over = true;
  },
  view(g) {                                   // never include the rules under unpulled blocks
    const { rules, ...rest } = g, v = JSON.parse(JSON.stringify(rest));
    v.known = {}; for (const id of Object.keys(g.known)) { const r = Tower.ruleFor(g, g.known[id]); v.known[id] = r.t === 'blank' ? 'Blank tile' : r.text; }
    v.secs = SEC; return v;
  }
};
module.exports = { Tower };
