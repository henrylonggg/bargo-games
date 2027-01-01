'use strict';
/* Levels, XP and specialty cards. XP is worked out from the player's stats, so it is always consistent with them. */
const MAXL = 100;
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
  return Math.floor(xp);
}
/* one card every 5 levels — later ones hit harder; the list repeats (with more uses) after level 50 */
const CATALOG = [   // every card is aimed at exactly one other player, and only works in multiplayer
  { id: 'pass',    name: 'Sit Out',        target: 'other', text: 'Pick a player to sit out their next turn.' },
  { id: 'sip',     name: 'Pick a Sip',     target: 'other', text: 'Pick a player to take 3 sips.' },
  { id: 'dodge',   name: 'Big Sip',        target: 'other', text: 'Pick a player to take 5 sips.' },
  { id: 'reverse', name: 'Hot Potato',     target: 'other', text: 'Hand your next penalty to a player.' },
  { id: 'finish',  name: 'Finish It',      target: 'other', text: 'Pick a player to finish their beer.' },
  { id: 'all',     name: 'Big Gulp',       target: 'other', text: 'Pick a player to take a huge gulp.' },
  { id: 'double',  name: 'Double Trouble', target: 'other', text: 'Pick a player to owe a double penalty next turn.' },
  { id: 'waterfall', name: 'Waterfall',    target: 'other', text: 'Pick a player to drink until you say stop.' },
  { id: 'ghost',   name: 'Ghost',          target: 'other', text: 'Pick a player to sit out the next two turns.' },
  { id: 'takeover', name: 'Takeover',      target: 'other', text: 'Pick a player to drink your next two penalties.' }
];
/* one-time bonus cards, one between each pair of badge tiers (bronze 5 · silver 15 · gold 30 · platinum 50 · diamond 75 · legend 100) */
const BONUS = [
  { id: 'snipe',   lvl: 12, name: 'Snipe',         target: 'other', once: true, text: 'One time only: pick a player to take 7 sips.' },
  { id: 'spotlight', lvl: 22, name: 'Spotlight',   target: 'other', once: true, text: 'One time only: pick a player to take their next penalty twice.' },
  { id: 'bounty',  lvl: 42, name: 'Bounty',        target: 'other', once: true, text: 'One time only: pick a player to drink 10 sips.' },
  { id: 'nuke',    lvl: 62, name: 'Nuke',          target: 'other', once: true, text: 'One time only: pick a player to finish their drink and take 5 more sips.' },
  { id: 'decree',  lvl: 87, name: 'Royal Decree',  target: 'other', once: true, text: 'One time only: pick a player to chug with no breaks.' }
];
const usesAt = L => L >= 80 ? 6 : L >= 40 ? 5 : L >= 25 ? 4 : L >= 15 ? 3 : 2;   // major cards: L5–10 = 2, L15–20 = 3, L25–35 = 4, L40–75 = 5, L80+ = 6
const minorUses = L => L >= 35 ? 3 : L >= 30 ? 2 : 1;                           // minor cards: 1 use through gold, never more than 3
/* minor cards: one between every pair of majors (levels 3, 8, 13 …). lighter punishments. */
const MINOR = [
  { id: 'nibble',  name: 'Nibble',   target: 'other', text: 'Pick a player to take 1 sip.' },
  { id: 'dabs',    name: 'Two Sips', target: 'other', text: 'Pick a player to take 2 sips.' },
  { id: 'cheers',  name: 'Cheers',   target: 'other', text: 'You and a player both take a sip.' },
  { id: 'lefty',   name: 'Lefty',    target: 'other', text: 'Pick a player to drink their next sip with their off hand.' },
  { id: 'toast',   name: 'Toast',    target: 'other', text: 'Pick a player to give a toast, then sip.' },
  { id: 'hush',    name: 'Hush',     target: 'other', text: 'Pick a player who can’t talk until their next turn, or they sip.' },
  { id: 'point',   name: 'Point',    target: 'other', text: 'Pick a player to take 2 sips, then they pick someone for 1.' },
  { id: 'spin',    name: 'Spin',     target: 'other', text: 'Pick a player to spin three times, then sip.' }
];
const minorAt = L => MINOR[Math.floor((L - 3) / 5) % MINOR.length];
/* specials that only come out of the daily chest */
const SPECIAL = [
  { id: 'wild',  name: 'Wild Card', target: 'other', once: true, text: 'Jackpot: pick a player to finish their drink and take 10 sips.' },
  { id: 'curse', name: 'Cursed Card', target: 'self', once: true, text: 'Bad luck. Play it on yourself: you take 3 sips.' }
];
/* rarity: every card has one, with a matching color used on the tiles, the battle pass and the daily wheel */
const RARITY = { common: { name: 'Common', col: '#aab4c8' }, rare: { name: 'Rare', col: '#3fa7ff' }, epic: { name: 'Epic', col: '#b45cff' }, legendary: { name: 'Legendary', col: '#ffb627' }, mythic: { name: 'Mythic', col: '#ff3d81' }, cursed: { name: 'Cursed', col: '#7fd94f' } };
const RARE_IDS = ['pass', 'sip', 'dodge', 'reverse'];
const rarOf = id => id === 'wild' ? 'mythic' : id === 'curse' ? 'cursed' : (id === 'finish' || BONUS.some(c => c.id === id)) ? 'legendary' : MINOR.some(c => c.id === id) ? 'common' : RARE_IDS.includes(id) ? 'rare' : 'epic';
const ALL = () => CATALOG.concat(BONUS, MINOR, SPECIAL);
const cardAt = M => CATALOG[(M / 5 - 1) % CATALOG.length];
function syncCards(u, level) {
  if (!Array.isArray(u.cards)) u.cards = [];
  const done = u.cardsG || 0;
  for (let M = done + 5; M <= level; M += 5) {
    const c = cardAt(M), n = usesAt(M), have = u.cards.find(x => x.id === c.id);
    if (have) { have.left += n; have.uses = Math.max(have.uses, n); have.lvl = M; } else u.cards.push({ id: c.id, lvl: M, uses: n, left: n });
    u.cardsG = M;
  }
  if (!Array.isArray(u.seenCards)) u.seenCards = [];
  for (let L = (Number.isInteger(u.minorG) ? u.minorG : -2) + 5; L <= Math.min(level, 98); L += 5) {
    const c = minorAt(L), n = minorUses(L), have = u.cards.find(x => x.id === c.id);
    if (have) { have.left += n; have.uses = Math.max(have.uses, n); } else u.cards.push({ id: c.id, lvl: L, uses: n, left: n, minor: true });
    u.minorG = L;
  }
  if (!Array.isArray(u.bonusG)) u.bonusG = [];
  BONUS.forEach(b => { if (level >= b.lvl && !u.bonusG.includes(b.id)) { u.bonusG.push(b.id); if (!u.cards.some(c => c.id === b.id)) u.cards.push({ id: b.id, lvl: b.lvl, uses: 1, left: 1, once: true }); } });
  u.cards.forEach(c => { if (!u.seenCards.includes(c.id)) u.seenCards.push(c.id); });
  return u.cards;
}
function grantCard(u, id, uses) {              // add uses of a card to a player's collection (chest rewards)
  if (!Array.isArray(u.cards)) u.cards = []; if (!Array.isArray(u.seenCards)) u.seenCards = [];
  const have = u.cards.find(c => c.id === id);
  if (have) { have.left += uses; have.uses = Math.max(have.uses, uses); } else u.cards.push({ id, lvl: 0, uses, left: uses });
  if (!u.seenCards.includes(id)) u.seenCards.push(id);
}

/* card upgrades, paid for with coins. Tracks: power (the card's number), people hit, plays per game, extra uses. */
const STAT = {
  nibble: { l: 'Sips', u: 'sip', b: 1, s: 1 }, dabs: { l: 'Sips', u: 'sip', b: 2, s: 1 }, cheers: { l: 'Sips each', u: 'sip', b: 1, s: 1 }, lefty: { l: 'Off-hand sips', u: 'sip', b: 1, s: 1 },
  toast: { l: 'Sips after the toast', u: 'sip', b: 1, s: 1 }, hush: { l: 'Turns silent', u: 'turn', b: 1, s: 1 }, point: { l: 'Sips', u: 'sip', b: 2, s: 1 }, spin: { l: 'Spins', u: 'spin', b: 3, s: 1 },
  pass: { l: 'Turns sat out', u: 'turn', b: 1, s: 1 }, sip: { l: 'Sips', u: 'sip', b: 3, s: 1 }, dodge: { l: 'Sips', u: 'sip', b: 5, s: 1 }, reverse: { l: 'Bonus sips', u: 'sip', b: 0, s: 1 }, finish: { l: 'Bonus sips', u: 'sip', b: 0, s: 1 },
  all: { l: 'Gulp length', u: 'sec', b: 3, s: 1 }, double: { l: 'Penalty multiplier', u: 'x', b: 2, s: 1 }, waterfall: { l: 'Waterfall length', u: 'sec', b: 5, s: 2 }, ghost: { l: 'Turns sat out', u: 'turn', b: 2, s: 1 }, takeover: { l: 'Penalties taken', u: 'pen', b: 2, s: 1 },
  snipe: { l: 'Sips', u: 'sip', b: 7, s: 1 }, spotlight: { l: 'Penalty multiplier', u: 'x', b: 2, s: 1 }, bounty: { l: 'Sips', u: 'sip', b: 10, s: 2 }, nuke: { l: 'Bonus sips', u: 'sip', b: 5, s: 2 }, decree: { l: 'Chug length', u: 'sec', b: 5, s: 2 }, wild: { l: 'Bonus sips', u: 'sip', b: 10, s: 2 }
};
const POWER_MAX = 5, TARGET_MAX = 3, PLAYS_MAX = 3, USES_MAX = 12;
const RMULT = { common: 1, rare: 1.5, epic: 2.5, legendary: 4, mythic: 6, cursed: 1 };      // higher rarity = pricier upgrades
const upState = (u, id) => { if (!u.cardUp) u.cardUp = {}; return u.cardUp[id] || (u.cardUp[id] = { p: 0, t: 1, g: 1, ub: 0 }); };
const upPeek = (u, id) => (u.cardUp && u.cardUp[id]) || { p: 0, t: 1, g: 1, ub: 0 };
const amtOf = (id, p) => { const s = STAT[id]; return s ? s.b + s.s * p : null; };
function upCost(id, track, st) { const r = upCost0(id, track, st); return r == null ? null : Math.round(r * 1.5); }
function upCost0(id, track, st) {
  const m = (RMULT[rarOf(id)] || 1) * (id === 'finish' ? 3 : 1), d = ALL().find(x => x.id === id); if (!d || d.target === 'self') return null;
  if (track === 'power') return STAT[id] && st.p < POWER_MAX ? Math.round(60 * m * (st.p + 1)) : null;
  if (track === 'targets') return st.t < TARGET_MAX ? Math.round((st.t === 1 ? 250 : 600) * m) : null;
  if (track === 'plays') return st.g < PLAYS_MAX ? Math.round((st.g === 1 ? 300 : 700) * m) : null;
  if (track === 'uses') return (st.ub || 0) < USES_MAX ? Math.round(40 * m * (1 + (st.ub || 0) * 0.25)) : null;
  return null;
}
module.exports = { STAT, RMULT, POWER_MAX, TARGET_MAX, PLAYS_MAX, USES_MAX, upState, upPeek, amtOf, upCost, RARITY, rarOf, MAXL, xpFor, levelOf, xpOf, CATALOG, BONUS, MINOR, SPECIAL, ALL, grantCard, minorUses, usesAt, cardAt, syncCards };
