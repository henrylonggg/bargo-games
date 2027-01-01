'use strict';
/* Levels, XP and specialty cards. XP is worked out from the player's stats, so it is always consistent with them. */
const MAXL = 125;              // 75 levels, then 50 prestige levels
const xpFor = L => L <= 1 ? 0 : Math.round(50 * Math.pow(L - 1, 1.5));          // total XP needed to reach level L  (L5 = 400, L15 = 2,930, L30 = 7,560, L50 = 17,200, L100 = 49,300)
const levelOf = xp => { let L = 1; while (L < MAXL && xp >= xpFor(L + 1)) L++; return L; };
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
const CLASSES = ['common', 'rare', 'epic', 'legendary', 'mythic', 'champion'];
const POOL = cls => DEFS.filter(c => c.cls === cls);
const MINOR = POOL('common'), CATALOG = DEFS.filter(c => c.cls !== 'common'), BONUS = [], SPECIAL = [];
const bonusFor = () => [];      // the level path gives commons, then rares. Everything else comes from chests and the shop.
/* cards start with uses by class; every upgrade adds more (see L6_USES). champions start with 3 */
const START_USES = { common: 1, rare: 2, epic: 3, legendary: 4, mythic: 4, champion: 3 };
const defOf = id => DEFS.find(c => c.id === id);
const startUses = id => { const d = defOf(id); return d && d.def ? 8 : (START_USES[rarOf(id)] || 3); };
const usesAt = () => 2, minorUses = () => 1;        // kept for old callers; real counts come from startUses
const minorAt = L => MINOR[Math.floor((L - 3) / 5) % MINOR.length];
const RARITY = { common: { name: 'Common', col: '#7fd0ff' }, rare: { name: 'Rare', col: '#2bf09a' }, epic: { name: 'Epic', col: '#b45cff' }, legendary: { name: 'Legendary', col: '#ff8a1f' }, mythic: { name: 'Mythic', col: '#ff3d81' }, champion: { name: 'Champion', col: '#ffe27a' } };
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

/* ---- upgrades: one overall level per card (0 to 6). Each level adds one use; level 3 lets it hit 2 players and level 6 hits 3. The count never changes. ---- */
const LV_MAX = 6, UP_UNITS = [2, 3, 5, 7, 12, 15];                      // price steps for a basic card; multiplied by the card's rarity below
const UP_SCALE = { common: 10, rare: 15, epic: 25, legendary: 40, champion: 80 };      // mythic cards can't be upgraded
const BUY_BASE = { common: 25, rare: 60, epic: 140, legendary: 300, mythic: 700, champion: 1200 };
const canUp = id => !!UP_SCALE[rarOf(id)];
const maxLv = id => rarOf(id) === 'champion' ? 8 : (rarOf(id) === 'epic' || rarOf(id) === 'legendary' || rarOf(id) === 'mythic') ? 7 : LV_MAX;       // epic and better can go to level 7 (unlimited); champions to level 8 (unlimited and twice a game)
const lvOfCard = (u, id) => Math.max(0, Math.min(maxLv(id), (u.cardLv && u.cardLv[id]) || 0));
const upBase = (id, lvl) => Math.round(2 * UP_UNITS[lvl] * UP_SCALE[rarOf(id)] * (id === 'finish' ? 1.5 : 1) * ((defOf(id) || {}).def ? 2 : 1));
const L7_COST = { epic: 2000, legendary: 3000, mythic: 3500, champion: 9000 }, L8_COST = 25000;
const upCost = (id, lvl) => { if (!canUp(id)) return null; if (lvl < LV_MAX) return upBase(id, lvl); if (lvl === LV_MAX && maxLv(id) >= 7) return L7_COST[rarOf(id)] || 3500; if (lvl === 7 && maxLv(id) === 8) return L8_COST; return null; };   // 6 to 7 (unlimited): epic 2,000 · legendary 3,000 · mythic 3,500 gems
const L6_USES = { common: 3, rare: 4, epic: 5, legendary: 6, mythic: 7, champion: 6 };      // total uses a card holds at level 6, counting its starting uses
const usesAtLv = (id, L) => { const st = startUses(id), cap = L6_USES[rarOf(id)] || st, ex = Math.max(0, cap - st); return st + Math.floor(Math.min(L, 6) * ex / 6); };
const usesGrant = (id, newLvl) => { if (newLvl >= 7) return 0; return Math.max(0, usesAtLv(id, newLvl) - usesAtLv(id, newLvl - 1)); };
const buyCost = (id, lvl) => Math.round(BUY_BASE[rarOf(id)] * (1 + 0.5 * lvl) * (id === 'finish' ? 1.5 : 1));   // getting a used-up card back; the higher its level, the more it costs
const isWhole = id => !!(defOf(id) || {}).whole, isDef = id => !!(defOf(id) || {}).def;
const secOf = (id, lvl) => { if (id === 'asshole') return 10; const d = defOf(id); return d && d.sec ? Math.floor(d.sec * (1 + 0.4 * Math.max(0, Math.min(lvl, 6) - 1)) + 1e-9) : 0; };          // the count grows 40% of the base per level (level 6 = 3x), and it is per player
const secEach = (id, lvl, n) => { const s = secOf(id, lvl); return n > 1 && s ? Math.max(1, Math.floor(s / n)) : s; };      // the total count for the level, shared out evenly: the average per player hit
const targetsOf = (id, lvl) => { if (id === 'wild' && lvl >= 7) return 4; if (id === 'asshole' || id === 'sheriff') return 1; const d = defOf(id); return !d || d.target !== 'other' ? 1 : 1 + (lvl >= 3 ? 1 : 0) + (lvl >= 6 ? 1 : 0); };
const forN = (t, n) => n > 1 ? t.replace(/\ba player\b/g, 'up to ' + n + ' players') + (/\d/.test(t) ? ' That count is the total, shared evenly between the players hit.' : '') : t;
const BEERS = { finish: 1, halfpint: 1, nuke: 1, apex: 1 };
const beerTxt = (id, lvl, d) => { const fin = id === 'apex' ? 'Pick a player to drink half a beer. The second play (level 8) is a whole beer.' : null; if (fin) return lvl >= 6 ? 'Pick 3 players: 2 drink half a beer and the last one finishes a whole one. Honor system.' : lvl >= 3 ? 'Pick up to 2 players to drink half a beer each. Honor system.' : fin;
  return lvl >= 6 ? 'Pick 3 players: 2 drink half a beer and the last one finishes a whole one. Honor system.' : lvl >= 3 ? 'Pick up to 2 players to drink half a beer each. Honor system.' : d.text + ' Honor system.'; };
const textOf = (id, lvl) => { const d = defOf(id); if (!d) return ''; if (d.beer === 'half') return beerTxt(id, lvl, d); if (id === 'wild' && lvl >= 7) return 'Jackpot: pick 4 players. 3 of them drink half their beer and the last one finishes a whole one. Honor system.'; return forN(d.text.replace('{s}', secOf(id, lvl)), targetsOf(id, lvl)); };
/* the rating on the front of a card: players, uses and count, each out of 99. Unlimited (level 7+) is always 99. */
const USES_SCORE = [50, 50, 60, 68, 75, 82, 88, 93, 96];
const ovrOf = (id, lvl) => {
  const d = defOf(id); if (!d) return 50; if (lvl >= 7) return 99;
  const t = d.target === 'self' ? 80 : ({ 1: 75, 2: 85, 3: 99 })[targetsOf(id, lvl)] || 75, u = USES_SCORE[Math.min(8, usesAtLv(id, lvl))] || 50, sec = secOf(id, lvl);
  const c = d.beer === 'whole' ? 99 : d.beer === 'half' ? 90 : sec ? Math.min(99, Math.round(48 + sec * 2.2)) : 88;
  return Math.min(98, Math.round(.4 * t + .3 * u + .3 * c));
};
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
  if (d.beer === 'half') { const w = id === 'apex' && lvl >= 8 ? ' (second play: a WHOLE beer!)' : ''; if (ts.length >= 3) return `${a.slice(0, -1).join(' and ')} drink half a beer, and ${a[a.length - 1]} finishes a whole one!${w}`; return ts.length === 2 ? `${a[0]} and ${a[1]} drink half a beer each!${w}` : `${a[0]} drinks half a beer!${w}`; }
  if (id === 'wild' && lvl >= 7 && ts.length >= 2) { const h = ts.slice(0, -1).map(n => '@' + n), last = '@' + ts[ts.length - 1]; return `JACKPOT! ${h.length > 1 ? h.slice(0, -1).join(', ') + ' and ' + h[h.length - 1] : h[0]} drink half their beer, and ${last} finishes a whole one!`; }
  const s = sOv != null ? sOv : secOf(id, lvl), t = ts.map(n => '@' + n).join(' and '), b = '@' + by;
  let out = LINES[id] ? LINES[id](t, s, b) : `${t} drinks for ${s} seconds!`;
  if (sOv != null && ts.length > 1) out = out.replace(/(\d+) seconds/, '$1 seconds each');
  if (ts.length > 1) { const V = { drinks: 'drink', sits: 'sit', gets: 'get', takes: 'take', finishes: 'finish', owes: 'owe', spins: 'spin', gives: 'give', chugs: 'chug', repeats: 'repeat', is: 'are', taps: 'tap', fakes: 'fake', says: 'say', names: 'name', swaps: 'swap', stands: 'stand', downs: 'down', pays: 'pay', runs: 'run', answers: 'answer', speaks: 'speak', does: 'do', rewinds: 'rewind', stares: 'stare', trade: 'trade' }, j = ts.map(n => '@' + n); const t2 = j.slice(0, -1).join(', ') + ' and ' + j[j.length - 1];
    out = out.split(t).join(t2).replace(t2 + ' ', t2 + '\u0001').replace(/\u0001(\w+)/, (m, v) => ' ' + (V[v] || v)).replace(' and drinks ', ' and drink '); }
  return out;
}
const PASS = { major: Array.from({ length: 15 }, (_, i) => cardAt(5 * (i + 1)).id), minor: Array.from({ length: 15 }, (_, i) => minorAt(3 + 5 * i).id) };
module.exports = { DEFS, POOL, CLASSES, ovrOf, usesAtLv, secEach, PASS, maxLv, usesGrant, isWhole, isDef, bonusFor, MAXL, xpFor, levelOf, xpOf, CATALOG, BONUS, MINOR, SPECIAL, ALL, RARITY, rarOf, cardAt, syncCards, grantCard, startUses, usesAt, minorUses, LV_MAX, UP_UNITS, canUp, lvOfCard, upCost, buyCost, secOf, targetsOf, textOf, lineOf, defOf };
