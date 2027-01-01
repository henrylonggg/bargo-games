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
const usesAt = L => Math.min(5, 2 + Math.floor(L / 15));            // L5–14: 2 uses, L15–29: 3, L30–44: 4, L45+: 5
const cardAt = M => CATALOG[(M / 5 - 1) % CATALOG.length];
function syncCards(u, level) {
  if (!Array.isArray(u.cards)) u.cards = [];
  const done = u.cardsG || 0;
  for (let M = done + 5; M <= level; M += 5) {
    const c = cardAt(M), n = usesAt(M), have = u.cards.find(x => x.id === c.id);
    if (have) { have.left += n; have.uses = Math.max(have.uses, n); have.lvl = M; } else u.cards.push({ id: c.id, lvl: M, uses: n, left: n });
    u.cardsG = M;
  }
  if (!Array.isArray(u.bonusG)) u.bonusG = [];
  BONUS.forEach(b => { if (level >= b.lvl && !u.bonusG.includes(b.id)) { u.bonusG.push(b.id); if (!u.cards.some(c => c.id === b.id)) u.cards.push({ id: b.id, lvl: b.lvl, uses: 1, left: 1, once: true }); } });
  return u.cards;
}
module.exports = { MAXL, xpFor, levelOf, xpOf, CATALOG, BONUS, usesAt, cardAt, syncCards };
