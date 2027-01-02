'use strict';
/* Levels, XP and specialty cards. XP is worked out from the player's stats, so it is always consistent with them. */
const MAXL = 10000;              // 10 prestiges of 75 levels (750), then levels keep counting to 10,000 with no rewards
const xpFor = L => L <= 1 ? 0 : Math.round(50 * Math.pow(L - 1, 1.5));          // total XP needed to reach level L  (L5 = 400, L15 = 2,930, L30 = 7,560, L50 = 17,200, L100 = 49,300)
const levelOf = xp => { if (!(xp > 0)) return 1; let L = Math.min(MAXL, Math.floor(Math.pow(xp / 50, 2 / 3)) + 1); while (L < MAXL && xp >= xpFor(L + 1)) L++; while (L > 1 && xp < xpFor(L)) L--; return L; };
function xpOf(u, gst, gxs) {
  const st = u.stats || {}, g = gst(u), x = gxs(u), P = x.poker, r = v => +v || 0;
  const guesses = r(st.correct) + r(st.wrong), acc = guesses ? r(st.correct) / guesses : 0;
  let xp = 0;
  xp += 30 * r(st.beers);                                   // every beer you log yourself (the big one)
  xp += 1.5 * r(st.correct) + 1.5 * r(x.cross.c);           // right guesses (Deathbox, Death Cross)
  xp += guesses >= 30 ? Math.min(150, Math.max(0, acc - 0.5) * 300) : 0;          // accuracy bonus once you have 30+ guesses
  xp += 2 * Math.min(20, r(st.longest));                    // best streak
  xp += 4 * r(g.holes);                                     // golf holes played
  xp += r(P.solo.h) + r(P.multi.h) + 8 * (r(P.solo.w) + r(P.multi.w));             // poker hands, poker wins
  xp += 25 * r(x.bus.won) + r(x.tower.pulls);               // rides finished, tower pulls
  xp += r(u.xpBonus);                                       // daily-chest XP and level-ups
  return Math.max(0, Math.floor(xp - (+u.xpBase || 0)));
}
const { DEFS } = require('./carddefs.js');
const CLASSES = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'champion'];
const POOL = cls => DEFS.filter(c => c.cls === cls);
const MINOR = POOL('common'), CATALOG = DEFS.filter(c => c.cls !== 'common'), BONUS = [], SPECIAL = [];
const bonusFor = () => [];      // the level path gives commons, then rares. Everything else comes from chests and the shop.
/* cards start with uses by class; every upgrade adds more (see L6_USES). champions start with 3 */
const START_USES = { common: 1, uncommon: 2, rare: 2, epic: 3, legendary: 4, champion: 3 };
const defOf = id => DEFS.find(c => c.id === id);
const startUses = id => { const d = defOf(id); return d && d.def ? 8 : (START_USES[rarOf(id)] || 3); };
const usesAt = () => 2, minorUses = () => 1;        // kept for old callers; real counts come from startUses
const minorAt = L => MINOR[Math.floor((L - 3) / 5) % MINOR.length];
const RARITY = { common: { name: 'Common', col: '#cfe6f5' }, uncommon: { name: 'Uncommon', col: '#4be36b' }, rare: { name: 'Rare', col: '#3d8bff' }, epic: { name: 'Epic', col: '#b45cff' }, legendary: { name: 'Legendary', col: '#ff8a1f' }, champion: { name: 'Champion', col: '#ffe27a' } };
const rarOf = id => { const d = defOf(id); return d ? d.cls : 'common'; };
const ALL = () => DEFS;
const PASS_RARES = ['pass', 'sip', 'dodge'];
const cardAt = M => defOf(M < 50 ? MINOR[(M / 5 - 1) % MINOR.length].id : PASS_RARES[(M / 5 - 10) % PASS_RARES.length]);      // commons up to level 45, rares from level 50
function syncCards(u, level) {
  if (!Array.isArray(u.cards)) u.cards = [];
  const give = (id, lvl, extra) => { const n = startUses(id), have = u.cards.find(x => x.id === id); if (have) { have.left += n; have.uses = Math.max(have.uses || 0, have.left); } else u.cards.push({ id, lvl, uses: n, left: n, ...(extra || {}) }); };
  const done = u.cardsG || 0;
  for (let M = done + 5; M <= level; M += 5) { give(cardAt(M).id, M); u.cardsG = M; }
  if (!Array.isArray(u.seenCards)) u.seenCards = [];
  for (let L = (Number.isInteger(u.minorG) ? u.minorG : -2) + 5; L <= Math.min(level, 73); L += 5) { give(minorAt(L).id, L, { minor: true }); u.minorG = L; }
  if (!Array.isArray(u.bonusG)) u.bonusG = [];
  bonusFor(u.season || 1).forEach(b => { if (level >= b.lvl && !u.bonusG.includes(b.id)) { u.bonusG.push(b.id); if (!u.cards.some(c => c.id === b.id) && !(u.seenCards || []).includes(b.id)) give(b.id, b.lvl); } });
  u.cards.forEach(c => { if (!u.seenCards.includes(c.id)) u.seenCards.push(c.id); });
  return u.cards;
}
function grantCard(u, id, uses) {              // add uses of a card to a player's collection (chest rewards)
  if (!Array.isArray(u.cards)) u.cards = []; if (!Array.isArray(u.seenCards)) u.seenCards = [];
  uses = uses || startUses(id);
  const have = u.cards.find(c => c.id === id);
  if (have) { have.left += uses; have.uses = Math.max(have.uses || 0, have.left); } else u.cards.push({ id, lvl: 0, uses, left: uses });
  if (!u.seenCards.includes(id)) u.seenCards.push(id);
}

/* ---- upgrades: every card has THREE upgrade tracks (each 0 to 6) and its card level is the LOWEST of the three, so keep them tight.
   People = how many players one play hits (half a person per level, rounded down), Usage = uses, Drink = the drink amount.
   Some cards swap a track for their own: single-target cards trade People for Cooldown, skip cards trade it for Skips, and so on. ---- */
const LV_MAX = 6, UP_UNITS = [2, 3, 5, 7, 12, 15];                      // price steps for a basic card; multiplied by the card's class below
const UP_SCALE = { common: 10, uncommon: 12, rare: 15, epic: 25, legendary: 40, champion: 80 };
const BUY_BASE = { common: 25, uncommon: 40, rare: 60, epic: 140, legendary: 300, champion: 1200 };
const canUp = id => !!UP_SCALE[rarOf(id)];
const maxLv = id => rarOf(id) === 'champion' ? 8 : (rarOf(id) === 'epic' || rarOf(id) === 'legendary' ) ? 7 : LV_MAX;       // after all three tracks hit 6: epic and better can take a diamond step (7, unlimited uses); champions a 8th (twice a game)
const TRK_NAME = { P: 'People', U: 'Usage', D: 'Drink', C: 'Cooldown', S: 'Skips' };
const TRK_SHARE = { P: .3, U: .3, C: .3, S: .3, D: .4 };            // Drink costs a little more than the other two; the three together equal the old single-level price
const tracksOfId = id => { const d = defOf(id) || {}; return d.tr || (d.def ? ['U', 'C', 'D'] : ['P', 'U', 'D']); };
const cardT = (u, id) => { u.cardT = u.cardT || {}; let t = u.cardT[id]; if (!t) { const l = (u.cardLv && u.cardLv[id]) || 0, b = Math.min(6, l); t = u.cardT[id] = { top: Math.max(0, l - 6) }; tracksOfId(id).forEach(k => { t[k] = b; }); } return t; };
const lvOfCard = (u, id) => { const t = cardT(u, id), m = Math.min(...tracksOfId(id).map(k => t[k] || 0)); return Math.min(maxLv(id), m >= 6 ? 6 + (t.top || 0) : m); };
const setCardLv = (u, id, l) => { l = Math.max(0, Math.min(maxLv(id), l)); u.cardT = u.cardT || {}; const t = u.cardT[id] = { top: Math.max(0, l - 6) }; tracksOfId(id).forEach(k => { t[k] = Math.min(6, l); }); u.cardLv = u.cardLv || {}; u.cardLv[id] = l; };
const syncLv = (u, id) => { u.cardLv = u.cardLv || {}; u.cardLv[id] = lvOfCard(u, id); };
const usesAtLv = (id, L) => startUses(id) + Math.ceil(Math.min(6, Math.max(0, L)) / 2);      // +1 use on levels 1, 3 and 5 only
const secOf = (id, L) => { const d = defOf(id); if (!d) return 0; L = Math.min(6, Math.max(0, L)); return d.sec ? Math.floor(d.sec * (1 + L / 3) + 1e-9) : 0; };
const kickOf = L => 3 * Math.min(6, Math.max(0, L));                  // cards with no timer of their own: the Drink track adds a kick-off / chaser / backlash of 3 seconds per level
const SOCIAL = ['cats', 'rhyme', 'standup'];
const targetsOf = (id, L) => { const d = defOf(id); if (!d || d.target !== 'other' || id === 'asshole') return 1; return Math.min(SOCIAL.includes(id) ? 4 : 3, 1 + Math.floor(Math.min(6, Math.max(0, L)) / 2)); };      // a new player on levels 2, 4 and 6; 3 is the cap, except the 3 social cards that reach 4
const coolOf = L => Math.max(30, Math.round(240 * (1 - .12 * Math.min(6, Math.max(0, L))) / 5) * 5);      // minutes between plays of the same card: 4h down to about 1h10
const skipOf = (id, L) => ((defOf(id) || {}).skip || 0) + Math.floor(Math.min(6, Math.max(0, L)) / 2);
/* levels that don't add a player or a use shave 20 minutes off the wait instead */
const coolFor = (id, T) => { T = T || {}; if (tracksOfId(id).includes('C')) return coolOf(T.C || 0); const P = tracksOfId(id).includes('P') ? Math.min(6, T.P || 0) : 0, U = Math.min(6, T.U || 0); const steps = (P ? P - (targetsOf(id, P) - 1) : 0) + Math.floor(U / 2); return Math.max(60, 240 - 20 * steps); };
const valOf = (id, k, L) => k === 'P' ? targetsOf(id, L) : k === 'U' ? usesAtLv(id, L) : k === 'C' ? coolOf(L) : k === 'S' ? skipOf(id, L) : (secOf(id, L) || kickOf(L));
const upBase = (id, lvl) => Math.round(2 * UP_UNITS[lvl] * UP_SCALE[rarOf(id)] * ((defOf(id) || {}).def ? 2 : 1));
const L7_COST = { epic: 2000, legendary: 3000, champion: 9000 }, L8_COST = 25000;
const trkCost = (id, k, L) => (!canUp(id) || L >= LV_MAX) ? null : Math.round(upBase(id, L) * (TRK_SHARE[k] || .3));
const topCost = (id, lvl) => !canUp(id) ? null : lvl === LV_MAX && maxLv(id) >= 7 ? (L7_COST[rarOf(id)] || 3500) : lvl === 7 && maxLv(id) === 8 ? L8_COST : null;
const isTop = (id, lvl) => lvl >= maxLv(id);
const levelsOf = (u, id) => { const t = cardT(u, id), o = {}; tracksOfId(id).forEach(k => { o[k] = t[k] || 0; }); return o; };
const buyCost = (id, lvl) => Math.round(BUY_BASE[rarOf(id)] * (1 + 0.5 * lvl));   // getting a used-up card back; the higher its level, the more it costs
const isWhole = id => !!(defOf(id) || {}).whole, isDef = id => !!(defOf(id) || {}).def;
const secEach = (id, L, n) => { const s = secOf(id, L) || kickOf(L); return n > 1 && s ? Math.max(1, Math.floor(s / n)) : s; };      // the total count, shared out evenly when more than one player is hit
const forN = (t, n) => n > 1 ? t.replace(/\ba player\b/g, 'up to ' + n + ' players') + (/\d/.test(t) ? ' That count is the total, shared evenly between the players hit.' : '') : t;
const textOf = (id, T) => { const d = defOf(id); if (!d) return ''; T = T || {}; const P = T.P || 0, Dl = T.D || 0, n = targetsOf(id, P), kick = d.sec ? 0 : kickOf(Dl);
  if (d.beer === 'half') { const base = n >= 3 ? 'Pick ' + n + ' players: ' + (n - 1) + ' drink half a beer and the last one finishes a whole one.' : n === 2 ? 'Pick up to 2 players to drink half a beer each.' : d.text; return base + (kick ? ' Then a ' + kick + '-second chaser.' : '') + ' Honor system.'; }
  return forN(d.text.replace('{s}', secOf(id, Dl)), n) + (kick ? (d.def ? ' The player who played the card you stopped drinks ' + kick + ' seconds.' : ' Kick-off: ' + kick + ' seconds on the spot.') : ''); };
/* the one line everyone sees when a card is played */
const LINES = {
  pass: (t, s) => `${t} sits out their next turn and drinks for ${s} seconds!`, ghost: (t, s) => `${t} sits out two turns and drinks for ${s} seconds!`,
  reverse: (t, s, b) => `${t} takes ${b}’s penalties for the whole game, unless they hand it back!`, all: (t, s) => `${t} takes a huge ${s}-second gulp!`,
  double: (t, s) => `${t} owes double on their next penalty, plus ${s} seconds now!`, waterfall: (t, s, b) => `WATERFALL! Whenever ${t} drinks, everyone drinks with them (${b}’s card), all game!`,
  takeover: (t, s, b) => `${t} drinks all of ${b}’s penalties for the whole game!`, spotlight: (t, s) => `${t} takes their next penalty twice, plus ${s} seconds!`,
  mate: (t, s, b) => `${t} is ${b}’s mate for the whole game: when one drinks, both drink!`, decree: (t, s) => `${t} chugs for ${s} seconds with no breaks!`,
  cheers: (t, s, b) => `${b} and ${t} both drink for ${s} seconds!`, clink: (t, s, b) => `${b} and ${t} clink and both drink for ${s} seconds!`,
  lefty: (t, s) => `${t} drinks ${s} seconds with their off hand!`, toast: (t, s) => `${t} gives a toast, then drinks for ${s} seconds!`,
  hush: (t, s) => `${t} can’t talk until their next turn, or drinks for ${s} seconds!`, point: (t, s) => `${t} drinks for ${s} seconds, then picks someone for a shorter one!`,
  spin: (t, s) => `${t} spins three times, then drinks for ${s} seconds!`, dizzy: (t, s) => `${t} spins five times, then drinks for ${s} seconds!`,
  wild: (t, s) => `JACKPOT! ${t} finishes their whole beer and keeps going, about ${s} seconds!`, blackout: (t, s) => `${t} drinks for ${s} seconds with their eyes closed!`,
  encore: (t, s) => `${t} repeats their last penalty, plus ${s} seconds!`, rewind: (t, s) => `${t} rewinds and drinks their last penalty again: ${s} seconds!`,
  asshole: (t, s, b) => `${t} does a ${s} count, then is the ASSHOLE for the rest of the game! They get whatever ${b} or the group wants!`,
  rev: (t, s, b) => `${b} reversed it!`, shield: (t, s, b) => `${b} blocked it!`, skipt: (t, s, b) => `${b} dodged it and sits out next turn!`,
  tiny: (t, s) => `${t} takes a tiny sip, just ${s} seconds.`, whisper: (t, s) => `${t} drinks ${s} seconds in total silence.`, pinky: (t, s) => `${t} drinks ${s} seconds with the pinky up!`,
  stare: (t, s) => `Everyone stares as ${t} drinks for ${s} seconds!`, kind: (t, s, b) => `${b} and ${t} trade compliments, then ${t} drinks ${s} seconds.`, tap: (t, s) => `${t} taps the can three times, then drinks for ${s} seconds!`,
  hiccup: (t, s) => `${t} fakes a hiccup, then drinks for ${s} seconds!`, rhyme: (t, s) => `${t} says a rhyme or drinks for ${s} seconds!`,
  copycat: (t, s) => `${t} drinks ${s} seconds and the player on their left copies them!`, speed: (t, s) => `${t} drinks ${s} seconds as fast as they can!`, lastcall: (t, s) => `LAST CALL! ${t} drinks ${s} seconds and stays silent until their next turn!`,
  swapseat: (t, s, b) => `${t} swaps seats with ${b}, then drinks for ${s} seconds!`, standup: (t, s) => `${t} stands on one foot and drinks for ${s} seconds!`, eyelock: (t, s, b) => `${t} drinks ${s} seconds holding eye contact with ${b}!`,
  cats: (t, s) => `${t} names five things in a category or drinks ${s} seconds!`, hotseat: (t, s) => `${t} is in the hot seat! Every refusal to answer is ${s} seconds!`,
  lightning: (t, s) => `${t} downs ${s} seconds at lightning speed!`, pressure: (t, s) => `${t} drinks ${s} seconds with no pauses under pressure!`, tax: (t, s) => `${t} pays the tax: ${s} seconds, and anyone who laughs drinks 3!`,
  inferno: (t, s) => `${t} chugs ${s} seconds with a free hand in the air!`, gauntlet: (t, s) => `${t} runs the gauntlet: ${s} seconds, then a 2-second sip from everyone else!`,
  butler: (t, s, b) => `${t} is everyone’s butler for the whole game!`, jester: (t, s) => `${t} speaks in a silly voice all game. Every slip is ${s} seconds!`, mute: (t, s) => `${t} can’t speak all game. Every word is ${s} seconds!`,
  dare: (t, s) => `${t} does a dare or drinks for ${s} seconds!`, sheriff: (t, s, b) => `${b} is the SHERIFF for the whole game!`, bard: (t, s) => `${t} answers in rhyme all game. Every miss is ${s} seconds!`,
  twin: (t, s) => `TWIN STRIKE! ${t} drinks for ${s} seconds!`, meteor: (t, s) => `METEOR! ${t} takes a ${s}-second hit!`, thunder: (t, s) => `THUNDER CLAP! ${t} drinks ${s} seconds and everyone else drinks 3!`,
  dragon: (t, s) => `DRAGON’S BREATH! ${t} chugs for ${s} seconds, no breaks!`, phoenix: (t, s) => `PHOENIX! ${t} drinks for ${s} seconds, and if it is blocked the card flies home!`,
  eclipse: (t, s) => `ECLIPSE! ${t} sits out their next turn and drinks ${s} seconds!`, warlord: (t, s, b) => `${b} is the WARLORD: whenever ${b} is hit, ${t} drinks too, all game!`
};
function lineOf(id, by, ts, lvl, sOv) {
  const d = defOf(id) || {}, a = ts.map(n => '@' + n);
  if (d.beer === 'half') { const w = (sOv > 0 ? ` Then a ${sOv}-second chaser!` : '') + (id === 'apex' ? ' (Level 8, second play: a WHOLE beer!)' : ''); if (ts.length >= 3) return `${a.slice(0, -1).join(' and ')} drink half a beer, and ${a[a.length - 1]} finishes a whole one!${w}`; return ts.length === 2 ? `${a[0]} and ${a[1]} drink half a beer each!${w}` : `${a[0]} drinks half a beer!${w}`; }
  const s = sOv != null ? sOv : (secOf(id, lvl) || kickOf(lvl)), t = ts.map(n => '@' + n).join(' and '), b = '@' + by;
  let out = LINES[id] ? LINES[id](t, s, b) : `${t} drinks for ${s} seconds!`;
  if (sOv != null && ts.length > 1) out = out.replace(/(\d+) seconds/, '$1 seconds each');
  if (ts.length > 1) { const V = { drinks: 'drink', sits: 'sit', gets: 'get', takes: 'take', finishes: 'finish', owes: 'owe', spins: 'spin', gives: 'give', chugs: 'chug', repeats: 'repeat', is: 'are', taps: 'tap', fakes: 'fake', says: 'say', names: 'name', swaps: 'swap', stands: 'stand', downs: 'down', pays: 'pay', runs: 'run', answers: 'answer', speaks: 'speak', does: 'do', rewinds: 'rewind', stares: 'stare', trade: 'trade' }, j = ts.map(n => '@' + n); const t2 = j.slice(0, -1).join(', ') + ' and ' + j[j.length - 1];
    out = out.split(t).join(t2).replace(t2 + ' ', t2 + '\u0001').replace(/\u0001(\w+)/, (m, v) => ' ' + (V[v] || v)).replace(' and drinks ', ' and drink '); }
  return out;
}
const PASS = { major: Array.from({ length: 15 }, (_, i) => cardAt(5 * (i + 1)).id), minor: Array.from({ length: 15 }, (_, i) => minorAt(3 + 5 * i).id) };
module.exports = { coolFor, SOCIAL, DEFS, POOL, CLASSES, TRK_NAME, tracksOfId, cardT, setCardLv, syncLv, valOf, coolOf, skipOf, kickOf, trkCost, topCost, levelsOf, usesAtLv, secEach, PASS, maxLv, isWhole, isDef, bonusFor, MAXL, xpFor, levelOf, xpOf, CATALOG, BONUS, MINOR, SPECIAL, ALL, RARITY, rarOf, cardAt, syncCards, grantCard, startUses, usesAt, minorUses, LV_MAX, UP_UNITS, canUp, lvOfCard, buyCost, secOf, targetsOf, textOf, lineOf, defOf };
