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
module.exports = { MAXL, xpFor, levelOf, xpOf, CATALOG, BONUS, MINOR, SPECIAL, ALL, grantCard, minorUses, usesAt, cardAt, syncCards };
