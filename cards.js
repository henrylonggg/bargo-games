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
/* one card every 5 levels. Every penalty is counted in REAL SECONDS of drinking (games are customizable, so sips would mean different things).
   {s} in a text is replaced by the card's seconds at the holder's upgrade level. */
const CATALOG = [
  { id: 'pass',    name: 'Sit Out',        target: 'other', sec: 5,  text: 'Pick a player to sit out their next turn and drink for {s} seconds.' },
  { id: 'sip',     name: 'Pick a Sip',     target: 'other', sec: 8,  text: 'Pick a player to drink for {s} seconds.' },
  { id: 'dodge',   name: 'Big Sip',        target: 'other', sec: 10,  text: 'Pick a player to drink for {s} seconds.' },
  { id: 'reverse', name: 'Hot Potato',     target: 'other', sec: 0, whole: 1, text: 'For the whole game: every penalty you would take goes to a player you pick first. They can hand it back once.' },
  { id: 'finish',  name: 'Finish It',      target: 'other', sec: 0, text: 'Pick a player to drink half a beer.' },
  { id: 'all',     name: 'Big Gulp',       target: 'other', sec: 18, text: 'Pick a player to take a huge {s}-second gulp.' },
  { id: 'double',  name: 'Double Trouble', target: 'other', sec: 10,  text: 'Pick a player to owe a double penalty next turn, plus {s} seconds now.' },
  { id: 'waterfall', name: 'Waterfall',    target: 'other', sec: 0, whole: 1, text: 'For the whole game: whenever the player you pick drinks, everyone drinks with them until they stop.' },
  { id: 'ghost',   name: 'Ghost',          target: 'other', sec: 10,  text: 'Pick a player to sit out the next two turns and drink for {s} seconds.' },
  { id: 'takeover', name: 'Takeover',      target: 'other', sec: 0, whole: 1, text: 'For the whole game: a player you pick drinks all of your penalties.' }
];
/* one-time bonus cards, one between each pair of badge tiers (bronze 5 · silver 15 · gold 30 · platinum 45 · diamond 60 · legend 75 = MAX) */
const BONUS = [
  { id: 'snipe',   lvl: 12, name: 'Snipe',         target: 'other', sec: 19, text: 'Pick a player to drink for {s} seconds.' },
  { id: 'spotlight', lvl: 22, name: 'Spotlight',   target: 'other', sec: 19, text: 'Pick a player to take their next penalty twice, plus {s} seconds now.' },
  { id: 'mate',    lvl: 32, name: 'Mate',          target: 'other', sec: 0, whole: 1, text: 'Pick a player to be your mate for the whole game: when one of you drinks, the other drinks too.' },
  { id: 'bounty',  lvl: 42, name: 'Bounty',        target: 'other', sec: 28, text: 'Pick a player to drink for {s} seconds.' },
  { id: 'nuke',    lvl: 62, name: 'Nuke',          target: 'other', sec: 37, text: 'Pick a player to finish their beer and keep going, about {s} seconds in all.' },
  { id: 'decree',  lvl: 72, name: 'Royal Decree',  target: 'other', sec: 28, text: 'Pick a player to chug with no breaks for {s} seconds.' },
  /* defensive cards: played when a card hits you, 8 uses, upgrades only add uses */
  { id: 'rev',     lvl: 27, def: 1, name: 'Reverse',   target: 'self', sec: 0, text: 'When a card hits you, send it straight back to the player who played it.' },
  { id: 'shield',  lvl: 47, def: 1, name: 'Block',     target: 'self', sec: 0, text: 'When a card hits you, cancel it completely.' },
  { id: 'skipt',   lvl: 57, def: 1, name: 'Skip Turn', target: 'self', sec: 0, text: 'When a card hits you, cancel it, then sit out your next turn.' },
  /* Season 2 additions (only from Feb 1, 2027) */
  { id: 'blackout', lvl: 17, s: 2, name: 'Blackout', target: 'other', sec: 34, text: 'Pick a player to drink for {s} seconds with their eyes closed.' },
  { id: 'encore',  lvl: 52, s: 2, name: 'Encore',  target: 'other', sec: 26, text: 'Pick a player to repeat their last penalty, plus {s} seconds.' }
];
const bonusFor = () => [];      // the level path no longer hands out bonus cards: it gives commons, then rares. Everything else comes from chests.
/* cards start with uses by rarity: common 1 · rare 2 · epic 3 · legendary 4 · mythic 4 · cursed 3. Every upgrade adds one more use. */
const START_USES = { common: 1, rare: 2, epic: 3, legendary: 4, mythic: 4, cursed: 3 };
const startUses = id => { const d = defOf(id); return d && d.def ? 8 : (START_USES[rarOf(id)] || 3); };
const usesAt = () => 2, minorUses = () => 1;        // kept for old callers; real counts come from startUses
/* minor cards: one between every pair of majors (levels 3, 8, 13 …). lighter punishments. */
const MINOR = [
  { id: 'nibble',  name: 'Nibble',   target: 'other', sec: 3, text: 'Pick a player to drink for {s} seconds.' },
  { id: 'dabs',    name: 'Two Sips', target: 'other', sec: 4, text: 'Pick a player to drink for {s} seconds.' },
  { id: 'cheers',  name: 'Cheers',   target: 'other', sec: 3, text: 'You and a player both drink for {s} seconds.' },
  { id: 'lefty',   name: 'Lefty',    target: 'other', sec: 4, text: 'Pick a player to drink {s} seconds with their off hand.' },
  { id: 'toast',   name: 'Toast',    target: 'other', sec: 4, text: 'Pick a player to give a toast, then drink for {s} seconds.' },
  { id: 'hush',    name: 'Hush',     target: 'other', sec: 5, text: 'Pick a player who can’t talk until their next turn, or they drink for {s} seconds.' },
  { id: 'point',   name: 'Point',    target: 'other', sec: 4, text: 'Pick a player to drink for {s} seconds, then they pick someone for a shorter one.' },
  { id: 'spin',    name: 'Spin',     target: 'other', sec: 4, text: 'Pick a player to spin three times, then drink for {s} seconds.' }
];
const minorAt = L => MINOR[Math.floor((L - 3) / 5) % MINOR.length];
/* specials that only come out of chests */
const SPECIAL = [
  { id: 'wild',  name: 'Wild Card', target: 'other', sec: 37, text: 'Jackpot: pick a player to finish their beer and keep going, about {s} seconds in all.' },
  { id: 'asshole', name: 'Asshole', target: 'other', sec: 10, whole: 1, text: 'Pick 1 player to be the asshole. They do a 10 count, then for the rest of the game they must get whatever you or the group wants (drinks, snacks, errands).' },
  { id: 'curse', name: 'Cursed Card', target: 'self', sec: 5, text: 'Bad luck. Play it on yourself: drink for {s} seconds.' }
];
const RARITY = { common: { name: 'Common', col: '#2bf09a' }, rare: { name: 'Rare', col: '#3fa7ff' }, epic: { name: 'Epic', col: '#b45cff' }, legendary: { name: 'Legendary', col: '#ffb627' }, mythic: { name: 'Mythic', col: '#ff3d81' }, cursed: { name: 'Cursed', col: '#ff8a1f' } };
const RARE_IDS = ['pass', 'sip', 'dodge', 'reverse'];
const rarOf = id => (id === 'wild' || id === 'asshole') ? 'mythic' : id === 'curse' ? 'cursed' : (id === 'finish' || id === 'reverse' || id === 'waterfall' || id === 'takeover' || BONUS.some(c => c.id === id)) ? 'legendary' : MINOR.some(c => c.id === id) ? 'common' : RARE_IDS.includes(id) ? 'rare' : 'epic';
const ALL = () => CATALOG.concat(BONUS, MINOR, SPECIAL);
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
const UP_SCALE = { common: 10, rare: 15, epic: 25, legendary: 40 };      // mythic and cursed cards can't be upgraded
const BUY_BASE = { common: 25, rare: 60, epic: 140, legendary: 300, mythic: 700, cursed: 40 };
const canUp = id => !!UP_SCALE[rarOf(id)];
const maxLv = id => (rarOf(id) === 'epic' || rarOf(id) === 'legendary' || rarOf(id) === 'mythic') ? 7 : LV_MAX;       // epic and better can go to level 7: diamond, unlimited uses
const lvOfCard = (u, id) => Math.max(0, Math.min(maxLv(id), (u.cardLv && u.cardLv[id]) || 0));
const upBase = (id, lvl) => Math.round(2 * UP_UNITS[lvl] * UP_SCALE[rarOf(id)] * (id === 'finish' ? 1.5 : 1) * ((defOf(id) || {}).def ? 2 : 1));
const L7_COST = { epic: 2000, legendary: 3000, mythic: 3500 };
const upCost = (id, lvl) => { if (!canUp(id)) return null; if (lvl < LV_MAX) return upBase(id, lvl); if (lvl === LV_MAX && maxLv(id) === 7) return L7_COST[rarOf(id)] || 3500; return null; };   // 6 to 7 (unlimited): epic 2,000 · legendary 3,000 · mythic 3,500 gems
const L6_USES = { common: 3, rare: 4, epic: 5, legendary: 6, mythic: 7, cursed: 5 };      // total uses a card holds at level 6, counting its starting uses
const usesAtLv = (id, L) => { const st = startUses(id), cap = L6_USES[rarOf(id)] || st, ex = Math.max(0, cap - st); return st + Math.floor(Math.min(L, 6) * ex / 6); };
const usesGrant = (id, newLvl) => { if (newLvl >= 7) return 0; return Math.max(0, usesAtLv(id, newLvl) - usesAtLv(id, newLvl - 1)); };
const buyCost = (id, lvl) => Math.round(BUY_BASE[rarOf(id)] * (1 + 0.5 * lvl) * (id === 'finish' ? 1.5 : 1));   // getting a used-up card back; the higher its level, the more it costs
const isWhole = id => !!(defOf(id) || {}).whole, isDef = id => !!(defOf(id) || {}).def;
const defOf = id => ALL().find(c => c.id === id);
const secOf = (id, lvl) => { if (id === 'asshole') return 10; const d = defOf(id); return d && d.sec ? Math.floor(d.sec * Math.pow(1.1, Math.max(0, Math.min(lvl, 6) - 1)) + 1e-9) : 0; };          // the count grows about 10% per level, and it is per player
const secEach = (id, lvl, n) => { const s = secOf(id, lvl); return n > 1 && s ? Math.max(1, Math.floor(s / n)) : s; };      // the total count for the level, shared out evenly: the average per player hit
const targetsOf = (id, lvl) => { if (id === 'wild' && lvl >= 7) return 4; if (id === 'asshole') return 1; const d = defOf(id); return !d || d.target !== 'other' ? 1 : 1 + (lvl >= 3 ? 1 : 0) + (lvl >= 6 ? 1 : 0); };
const forN = (t, n) => n > 1 ? t.replace(/\ba player\b/g, 'up to ' + n + ' players') + (/\d/.test(t) ? ' That count is the total, shared evenly between the players hit.' : '') : t;
const textOf = (id, lvl) => { if (id === 'finish') return lvl >= 6 ? 'Pick 3 players: 2 drink half a beer and the last one finishes a whole one. Honor system.' : lvl >= 3 ? 'Pick up to 2 players to drink half a beer each. Honor system.' : 'Pick a player to drink half a beer. Honor system.'; if (id === 'wild' && lvl >= 7) return 'Jackpot: pick 4 players. 3 of them drink half their beer and the last one finishes a whole one. Honor system.'; const d = defOf(id); return d ? forN(d.text.replace('{s}', secOf(id, lvl)), targetsOf(id, lvl)) : ''; };
/* the one line everyone sees when a card is played */
function lineOf(id, by, ts, lvl, sOv) {
  if (id === 'finish') { const a = ts.map(n => '@' + n); if (ts.length >= 3) return `${a.slice(0, -1).join(' and ')} drink half a beer, and ${a[a.length - 1]} finishes a whole one!`; return ts.length === 2 ? `${a[0]} and ${a[1]} drink half a beer each!` : `${a[0]} drinks half a beer!`; }
  if (id === 'wild' && lvl >= 7 && ts.length >= 2) { const h = ts.slice(0, -1).map(n => '@' + n), last = '@' + ts[ts.length - 1]; return `JACKPOT! ${h.length > 1 ? h.slice(0, -1).join(', ') + ' and ' + h[h.length - 1] : h[0]} drink half their beer, and ${last} finishes a whole one!`; }
  const s = sOv != null ? sOv : secOf(id, lvl), t = ts.map(n => '@' + n).join(' and '), b = '@' + by;
  const L = {
    pass: `${t} sits out their next turn and drinks for ${s} seconds!`, sip: `${t} drinks for ${s} seconds!`, dodge: `${t} drinks for ${s} seconds!`,
    reverse: `${t} takes ${b}’s penalties for the whole game, unless they hand it back!`, finish: `${t} finishes their full beer!`, all: `${t} takes a huge ${s}-second gulp!`,
    double: `${t} owes double on their next penalty, plus ${s} seconds now!`, waterfall: `WATERFALL! Whenever ${t} drinks, everyone drinks with them (${b}’s card), all game!`,
    ghost: `${t} sits out two turns and drinks for ${s} seconds!`, takeover: `${t} drinks all of ${b}’s penalties for the whole game!`,
    snipe: `${t} drinks for ${s} seconds!`, spotlight: `${t} takes their next penalty twice, plus ${s} seconds!`, mate: `${t} is ${b}’s mate for the whole game: when one drinks, both drink!`,
    bounty: `${t} drinks for ${s} seconds!`, nuke: `${t} finishes their beer and keeps going, about ${s} seconds!`, decree: `${t} chugs for ${s} seconds with no breaks!`,
    nibble: `${t} drinks for ${s} seconds.`, dabs: `${t} drinks for ${s} seconds.`, cheers: `${b} and ${t} both drink for ${s} seconds!`, lefty: `${t} drinks ${s} seconds with their off hand!`,
    toast: `${t} gives a toast, then drinks for ${s} seconds!`, hush: `${t} can’t talk until their next turn, or drinks for ${s} seconds!`, point: `${t} drinks for ${s} seconds, then picks someone for a shorter one!`,
    spin: `${t} spins three times, then drinks for ${s} seconds!`, wild: `JACKPOT! ${t} finishes their beer and keeps going, about ${s} seconds!`,
    blackout: `${t} drinks for ${s} seconds with their eyes closed!`, encore: `${t} repeats their last penalty, plus ${s} seconds!`,
    asshole: `${t} does a ${s} count, then is the ASSHOLE for the rest of the game! They get whatever ${b} or the group wants!`, rev: `${b} reversed it!`, shield: `${b} blocked it!`, skipt: `${b} dodged it and sits out next turn!`, curse: `Cursed! ${t} drinks for ${s} seconds!`
  };
  let out = L[id] || `${t} drinks for ${s} seconds!`;
  if (sOv != null && ts.length > 1) out = out.replace(/(\d+) seconds/, '$1 seconds each');
  if (ts.length > 1) { const V = { drinks: 'drink', sits: 'sit', gets: 'get', takes: 'take', finishes: 'finish', owes: 'owe', spins: 'spin', gives: 'give', chugs: 'chug', repeats: 'repeat', is: 'are' }, j = ts.map(n => '@' + n); const t2 = j.slice(0, -1).join(', ') + ' and ' + j[j.length - 1];
    out = out.split(t).join(t2).replace(t2 + ' ', t2 + '\u0001').replace(/\u0001(\w+)/, (m, v) => ' ' + (V[v] || v)).replace(' and drinks ', ' and drink '); }
  return out;
}
const PASS = { major: Array.from({ length: 15 }, (_, i) => cardAt(5 * (i + 1)).id), minor: Array.from({ length: 15 }, (_, i) => minorAt(3 + 5 * i).id) };
module.exports = { secEach, PASS, maxLv, usesGrant, isWhole, isDef, bonusFor, MAXL, xpFor, levelOf, xpOf, CATALOG, BONUS, MINOR, SPECIAL, ALL, RARITY, rarOf, cardAt, syncCards, grantCard, startUses, usesAt, minorUses, LV_MAX, UP_UNITS, canUp, lvOfCard, upCost, buyCost, secOf, targetsOf, textOf, lineOf, defOf };
