'use strict';
/* Bargo server — zero dependencies (Node 18+).
   - serves the game page from ./public
   - JSON API under /api (accounts, friends, invites, rooms)
   - runs the Deathbox engine itself, so players can't cheat
   Storage: a JSON file (DATA_DIR) by default, or Supabase (SUPABASE_URL + SUPABASE_SERVICE_KEY) or Upstash Redis so data
   survives restarts on hosts with no persistent disk (e.g. Render free). */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { Engine } = require('./engine.js');
const { Golf } = require('./golf.js');
const { Tower } = require('./tower.js');
const { Bus } = require('./bus.js');
const { Bump } = require('./bump.js');
const { Poker } = require('./poker.js');
const { Kings } = require('./kings.js');
const { Cross } = require('./cross.js');
const Bots = require('./bots.js');
const Lv = require('./cards.js');
const CHEST_MS = 2 * 3600 * 1000;      // the timed free chest comes every 2 hours
const WHEEL_START = +process.env.WHEEL_START_MS || 0;            // first official spin: Jan 2 2027, 10:00am US Eastern
/* ---- free spins: welcome spins (5, or 10 for henry), tier spins (bronze 1 … legend 6), then one daily spin on a 24h ticker ---- */
const TIER_AT = [5, 15, 30, 50, 75, 100];
const spinGate = u => isCreator(u) || Date.now() >= WHEEL_START;          // everyone else waits for the official launch
function resetCreatorRewards(u) {         // one-time clean slate for the creator: spins back to 10, earlier wheel winnings removed
  if (!isCreator(u) || u.rewardsReset === 2) return; u.rewardsReset = 2;
  u.xpBonus = 0; u.coinBonus = 0; u.coinSpent = 0; u.coinPeak = 0; u.lvCoinPeak = 0; u.boost = null; u.xpSeen = undefined;
  u.cards = []; u.seenCards = []; u.minorG = []; u.bonusG = []; u.cardUp = {};
  u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = 0; u.bonusSpins = 0; u.tierSpinG = TIER_AT.filter(l => realLv(u) >= l).length;
}
/* ---- XP multipliers: collected as uses, upgraded per tier (longer, stronger, more uses) ---- */
const MULT_TIERS = [1.25, 1.5, 1.75, 2, 2.25, 2.5, 3, 4], MULT_D = 4, MULT_P = 2;
const USE_PRICE = { 1.25: 1500, 1.5: 3000, 1.75: 5000, 2: 8000, 2.25: 15000, 2.5: 28000, 3: 50000, 4: 120000 };
const usePrice = m => USE_PRICE[m] || 8000;        // shop prices: 2x 350, 3x 700, 4x 1000; in between is a straight line
function mState(u, m) { u.multUp = u.multUp || {}; const k = String(m); return u.multUp[k] || (u.multUp[k] = { d: 0, p: 0, ub: 0 }); }
function multCost(m, tr, st) {
  return null;                                                                                 // multipliers cannot be upgraded

  const base = usePrice(m);
  if (tr === 'd') return st.d < MULT_D ? Math.round(base * .5 * (st.d + 1)) : null;          // +30 min each, up to +2h
  if (tr === 'p') return st.p < MULT_P ? Math.round(base * 1.5 * (st.p + 1)) : null;         // +0.25x each, up to +0.5x
  if (tr === 'u') return st.ub < 20 ? Math.round(base * (1 + .3 * st.ub)) : null;            // one more use; each extra one costs 30% more
  return null;
}
function addMult(u, m) { u.boostInv = (u.boostInv || []).concat([m]).slice(-60); u.seenMult = u.seenMult || []; if (!u.seenMult.includes(m)) u.seenMult.push(m); }
function multsView(u) {
  const inv = u.boostInv || []; u.seenMult = u.seenMult || []; inv.forEach(m => { if (!u.seenMult.includes(m)) u.seenMult.push(m); });
  return MULT_TIERS.map(m => { const st = mState(u, m), n = inv.filter(x => x === m).length;
    return { m, n, seen: u.seenMult.includes(m), d: 0, p: 0, ub: 0, eff: m, hours: 2, cost: { d: null, p: null, u: null } }; });
}
function restoreCreatorLevelCards(u) {    // one-time: give the creator back the cards his level earns (the wipe kept them marked as already given)
  if (!isCreator(u) || u.lvCardsBack) return; u.lvCardsBack = 1; u.cardsG = 0; u.minorG = undefined; u.bonusG = [];
}
function wipeCreatorCards(u) {            // one-time: take away the creator's cards (level-card grants are kept marked as given, so they do not come back)
  if (!isCreator(u) || u.cardsWipe) return; u.cardsWipe = 1; u.cards = []; u.seenCards = []; u.cardUp = {};
}
const SELL = { common: 12, uncommon: 20, rare: 32, epic: 80, legendary: 200, champion: 900 };      // gems per card use; always well under what a card costs to get
function wipeCreatorXp(u) {               // one-time: the creator starts from scratch on XP with the chests
  if (!isCreator(u) || u.xpWipe) return; u.xpWipe = 1; u.xpBonus = 0; u.boost = null; u.boostInv = []; u.xpSeen = undefined;
}
function resetCreatorXpCaps(u) {          // one-time: remove the creator's earlier wheel XP and gems
  if (!isCreator(u) || u.xpCapsReset) return; u.xpCapsReset = 1;
  u.xpBonus = 0; u.coinBonus = 0; u.coinSpent = 0; u.boost = null; u.xpSeen = undefined;
}
function rankGemReset(u) {               // one-time, everyone: ranks (XP) and gems back to zero; game history, stats, objectives and cards are kept; then the new-player gift
  if (u.rr1) return; u.rr1 = 1;
  const raw = Lv.xpOf({ ...u, xpBase: 0, xpBonus: 0 }, gst, gxs);
  u.xpBase = Math.max(0, raw); u.xpBonus = 0; u.xpSeen = undefined; u.boost = null; u.tierSpinG = 0;
  u.coinBonus = 0; u.coinSpent = 0; u.coinPeak = 0; u.lvCoinPeak = 0; u.coinOffset = 0; u.coinBonus = 2500;
  u.coinOffset = 0; u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = 0; u.chestTier = undefined; u.bonusSpins = 0;
  u.wheelWelcome = 1; u.wheelBank = 3;
}
const UPGRADE_XP = 0.045;                  // every gem spent on a card upgrade earns this much XP
function cardSpendEst(u) {               // gems the account's current card levels cost (the game never recorded real spending before)
  const src = u.god && u.godStash ? u.godStash : u, cT = src.cardT || {}, cL = src.cardLv || {}; let spent = 0;
  new Set([...Object.keys(cT), ...Object.keys(cL)]).forEach(id => {
    if (!Lv.defOf(id) || !Lv.canUp(id)) return; const ks = Lv.tracksOfId(id), l = cL[id] || 0, b = Math.min(6, l), t = cT[id] || { top: Math.max(0, l - 6) };
    ks.forEach(k => { const n = Math.min(6, cT[id] ? (t[k] || 0) : b); for (let i = 0; i < n; i++) spent += Lv.trkCost(id, k, i) || 0; });
    const top = t.top || 0; if (top >= 1) spent += Lv.topCost(id, 6) || 0; if (top >= 2) spent += Lv.topCost(id, 7) || 0;
  });
  return spent;
}
function upgradeXpBackfill(u) {          // one-time, everyone: XP for card spending already done = UPGRADE_XP of the gems (worked out from each card's current levels)
  if (u.upXp2) return; const spent = cardSpendEst(u);
  if (!u.upXp1) { u.cardGems = (u.cardGems || 0) + spent; u.xpBonus = (u.xpBonus || 0) + Math.round(spent * UPGRADE_XP); }
  else u.xpBonus = Math.max(0, (u.xpBonus || 0) - Math.round(spent * (0.10 - UPGRADE_XP)));         // the first version paid 10%: take the extra back
  u.upXp1 = 1; u.upXp2 = 1;
}
const CARDS_OFF = true;                  // cards are gone from the game; cards.js stays only for levels, XP and multipliers
function bottleReset1(u) {               // one-time: everybody back to 0 XP except the creator, who starts at level 15; every card thing removed
  if (u.bc1) return; u.bc1 = 1;
  const raw = Lv.xpOf({ ...u, xpBase: 0, xpBonus: 0 }, gst, gxs);
  u.xpBase = Math.max(0, raw); u.xpBonus = isCreator(u) ? Lv.xpFor(15) : 0; u.xpSeen = undefined; u.boost = null; u.god = 0;
  ['cards', 'seenCards', 'cardLv', 'cardT', 'cardLast', 'cardStats', 'deck', 'tok', 'dealGot', 'dealDay', 'godStash', 'cardsG', 'bonusG', 'cardGems'].forEach(k => { delete u[k]; });
}
function freshStart(u) {                 // one-time, everyone: gems, chest XP and boosters back to zero, and 3 chests to open right now
  if (u.fresh2) return; u.fresh2 = 1; u.xpBonus = 0; u.boost = null; u.boostInv = []; u.xpSeen = undefined;
  u.coinOffset = 0; u.coinOffset = -coinsOf(u); u.capsZero = 1; u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = Date.now(); u.clock2 = 1; u.welcome3 = 1;
}
function freshStart3(u) {                // one-time, everyone: gems to zero, 3 chests, and the 24h clock waits until the 3rd is opened
  if (u.fresh3) return; u.fresh3 = 1; u.coinOffset = 0; u.coinOffset = -coinsOf(u); u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = 0; u.chestTier = undefined;
}
function lvPay(u) {                      // one-time: credit the gems for every level the account has already reached (25 each, 100 every 5th), keeping everything else
  if (u.lvPay) return; u.lvPay = 1; const before = coinsOf(u), L = levelCoins(u);
  u.lvCoinPeak = L; u.coinOffset = 0; const raw0 = coinsOf(u); u.coinOffset = before - raw0 + L;
}
const SEASON2_AT = Date.parse('2027-02-01T05:00:00Z');        // midnight Eastern on Feb 1, 2027: Season 1 ends Jan 31 at 11:59 PM
const seasonNow = () => Date.now() >= SEASON2_AT ? 2 : 1;
function seasonRoll(u) {                  // new season: level progress starts over; gems, cards and chests are kept
  const s = seasonNow(); if ((u.season || 1) >= s) return; u.season = s; coinsOf(u);          // refresh the gem peaks from this season's XP before banking them
  const play = Lv.xpOf({ ...u, xpBase: 0 }, gst, gxs) - (u.xpBonus || 0);
  u.coinBonus = (u.coinBonus || 0) + (u.coinPeak || 0) + (u.lvCoinPeak || 0); u.coinPeak = 0; u.lvCoinPeak = 0;
  u.xpBase = Math.max(0, play); u.xpBonus = 0; u.xpSeen = undefined; u.boost = null;
  u.cardsG = 0; u.minorG = undefined; u.bonusG = []; save();
}
function redoCreatorChests(u) {          // one-time, creator only: take back everything the chests gave (XP, gems, boosters, cards) and hand out the 3 welcome chests again
  if (!isCreator(u) || u.chestRedo1) return; u.chestRedo1 = 1;
  u.xpBonus = 0; u.xpSeen = undefined; u.boost = null; u.boostInv = []; u.multUp = {};
  u.coinBonus = 0; u.coinSpent = 0; u.coinOffset = -(u.coinPeak || 0);                 // keeps the gems from levels, drops the rest
  u.cards = []; u.seenCards = []; u.cardsG = 0; u.minorG = undefined; u.bonusG = []; u.cardLv = {}; u.cardLast = {};           // level cards come back on their own
  u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = 0; u.chestTier = undefined;
}
function redoCreatorChests2(u) {         // one-time, creator only: take back everything again and recompute level gems with the new schedule
  if (!isCreator(u) || u.chestRedo2) return; u.chestRedo2 = 1;
  u.xpBonus = 0; u.xpSeen = undefined; u.boost = null; u.boostInv = []; u.multUp = {};
  u.coinBonus = 0; u.coinSpent = 0; u.lvCoinPeak = 0; u.coinOffset = -(u.coinPeak || 0);
  u.cards = []; u.seenCards = []; u.cardsG = 0; u.minorG = undefined; u.bonusG = []; u.cardLv = {}; u.cardLast = {};
  u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = 0; u.chestTier = undefined;
}
/* ---- gem wheel: one welcome spin for everyone, plus a spin every Monday and every Friday (claimable any time that day, US Eastern) ---- */
const WHEEL = [{ v: 150, w: 40 }, { v: 250, w: 25 }, { v: 0, w: 15 }, { v: 500, w: 15 }, { v: 1000, w: 5 }];
const etParts = (t = Date.now()) => { const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(t)), g = k => (f.find(p => p.type === k) || {}).value; return { key: g('year') + '-' + g('month') + '-' + g('day'), wd: g('weekday') }; };
function wheelSync(u) {
  if (!u.wheelWelcome) { u.wheelWelcome = 1; u.wheelBank = (u.wheelBank || 0) + 1; }
  const e = etParts(); if (u.wheelDay !== e.key) { u.wheelDay = e.key; u.wheelDayLeft = (e.wd === 'Mon' || e.wd === 'Fri') ? 1 : 0; }
}
function wheelView(u) {
  wheelSync(u); const e = etParts(), day = u.wheelDayLeft || 0, bank = u.wheelBank || 0, days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const i = days.indexOf(e.wd), nx = (i >= 1 && i <= 4) ? 'Friday' : 'Monday';
  return { n: day + bank, day, bank, next: nx };
}
function trimCreatorCards(u) {            // one-time, creator only: real cards back to just the level rewards (chest cards removed)
  if (!isCreator(u) || u.cardsTrim1) return; u.cardsTrim1 = 1; const t = u.god && u.godStash ? u.godStash : u;
  t.cards = []; t.seenCards = []; t.cardsG = 0; t.minorG = undefined; t.bonusG = []; t.cardLv = {}; t.cardLast = {};
}
/* ---- daily streak: claim once per US Eastern calendar day; skip a day and it starts over at day 1 ---- */
const STREAK = [100, 125, 150, 200, 300, 400, 600, 800, 1050, 1250];      // gems at levels under 15; x1.5 from level 15 to 45, x2.25 above that
const streakMult = L => L < 15 ? 1 : L <= 45 ? 1.5 : 2.25, streakPrize = (i, L) => Math.round(STREAK[i] * streakMult(L) / 5) * 5;
const dayMinus = (key, n) => { const [y, m, d] = key.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d - n)); return t.getUTCFullYear() + '-' + String(t.getUTCMonth() + 1).padStart(2, '0') + '-' + String(t.getUTCDate()).padStart(2, '0'); };
function streakView(u) {
  const k = etParts().key, st = u.streak || { n: 0, last: null };
  const claimed = st.last === k, cont = st.last === dayMinus(k, 1), day = claimed ? st.n : (cont ? st.n % 10 + 1 : 1), L = realLv(u), prizes = STREAK.map((_, i) => streakPrize(i, L));
  return { day, claimed, can: !claimed, xps: prizes.map(p => Math.floor(p / 2)), prizes, mult: streakMult(L), reward: prizes[day - 1], kept: claimed || cont };
}
function launchGrant(u) {                 // one-time, everyone who joined earlier: 1,000 gems and 3 chests to open (new accounts already start with them)
  if (u.launch1) return; u.launch1 = 1; if (!isCreator(u)) u.coinBonus = (u.coinBonus || 0) + 1000; if ((u.welcomeLeft || 0) < 3) u.welcomeLeft = 3;
}
function creatorGems1000(u) {           // one-time, creator only: gems set to 1,000
  if (!isCreator(u) || u.gems1000) return; u.gems1000 = 1; const c = coinsOf(u); u.coinOffset = (u.coinOffset || 0) + (1000 - c);
}
function freshCreator5(u) {              // one-time, creator only: a clean slate at level 5 with 175 gems
  if (!isCreator(u) || u.fresh5) return; u.fresh5 = 1;
  if (u.god) godSet(u, false); u.god = 0;
  u.stats = blankStats(); u.golf = blankGolf(); u.gx = undefined; u.glog = []; u.xpBonus = Lv.xpFor(5); u.xpSeen = undefined; u.boost = null; u.boostInv = []; u.multUp = {};
  u.cards = []; u.seenCards = []; u.cardLv = {}; u.cardLast = {}; u.cardsG = 0; u.minorG = undefined; u.bonusG = []; u.cardUp = {};
  u.premium = false; u.plusCard = 0; u.freeG2 = 0; u.premG2 = 0; u.pq = {}; u.games = []; u.p7 = undefined; u.ass7 = undefined; u.tok = {}; u.tokA = u.tokW1 = u.tokW2 = undefined; u.objDone = {}; u.streak = undefined; u.orders = undefined;
  u.coinBonus = 0; u.coinSpent = 0; u.coinPeak = 0; u.lvCoinPeak = 0; u.coinOffset = 0; u.coinOffset = 175 - coinsOf(u);
  u.wheelBank = 0; u.wheelDay = undefined; u.welcomeG = 1; u.welcomeLeft = 0; u.chestAt = Date.now(); u.chestTier = undefined; u.bonusSpins = 0;
}
function freshCreator6(u) {              // one-time, creator only: a clean slate: XP 0, gems only from the pass, regular Premium, and the new-player start
  if (!isCreator(u) || u.fresh6) return; u.fresh6 = 1;
  if (u.god) godSet(u, false); u.god = 0;
  u.stats = blankStats(); u.golf = blankGolf(); u.gx = undefined; u.glog = []; u.xpBonus = 0; u.xpSeen = undefined; u.boost = null; u.boostInv = []; u.multUp = {};
  u.cards = []; u.seenCards = []; u.cardLv = {}; u.cardLast = {}; u.cardsG = 0; u.minorG = undefined; u.bonusG = []; u.cardUp = {};
  u.premium = true; u.plusCard = 0; u.freeG2 = 0; u.premG2 = 0; u.pq = { rare: 1, epic: 1, legendary: 1 }; u.games = []; u.p7 = undefined; u.ass7 = undefined; u.tok = {}; u.tokA = u.tokW1 = u.tokW2 = undefined; u.objDone = {}; u.streak = undefined; u.orders = undefined;
  u.coinBonus = 0; u.coinSpent = 0; u.coinPeak = 0; u.lvCoinPeak = 0; u.coinOffset = 0; u.launch1 = 1; u.grant25 = 1; u.wheelWelcome = undefined; u.wheelDay = undefined; u.wheelDayLeft = 0;
  u.wheelBank = 0; u.welcomeG = 1; u.welcomeLeft = 0; u.chestAt = Date.now(); u.chestTier = undefined; u.bonusSpins = 0;
}
function resetCreatorNow(u) {            // one-time, creator only: chest XP removed, gems set to 175, 3 free chests back
  if (!isCreator(u) || u.nowReset1) return; u.nowReset1 = 1;
  u.xpBonus = 0; u.xpSeen = undefined; u.boost = null;
  const c = coinsOf(u); u.coinOffset = (u.coinOffset || 0) + (175 - c);
  u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = 0; u.chestTier = undefined;
}
const GOD_KEYS = ['cards', 'cardLv', 'cardT', 'seenCards', 'cardLast', 'cardsG', 'minorG', 'bonusG'], GOD_USES = 9999;
function godSet(u, on) {                  // creator only: swap in every card, fully upgraded, with unlimited uses; swapping back restores the real ones
  if (on && !u.god) {
    u.godStash = {}; GOD_KEYS.forEach(k => { u.godStash[k] = u[k] === undefined ? null : JSON.parse(JSON.stringify(u[k])); });
    const ids = Lv.ALL().filter(c => !c.s || c.s <= seasonNow()).map(c => c.id);
    u.cards = ids.map(id => { const n = Lv.maxLv(id) >= 7 ? 99999 : 8; return { id, lvl: 0, uses: n, left: n }; }); u.cardLv = {}; u.cardT = {}; ids.forEach(id => { Lv.setCardLv(u, id, Lv.maxLv(id)); });
    u.seenCards = ids.slice(); u.cardLast = {}; u.cardsG = Lv.MAXL; u.minorG = 73; u.bonusG = Lv.ALL().map(c => c.id); u.god = 1;
  } else if (!on && u.god) {
    GOD_KEYS.forEach(k => { const v = u.godStash && u.godStash[k]; if (v === null || v === undefined) delete u[k]; else u[k] = v; });
    u.godStash = undefined; u.god = 0;
  }
}
function welcomeToThree(u) {              // one-time: welcome chests are 3 for everyone; the 24h clock starts when the 3rd is opened
  if (u.welcome3) return; u.welcome3 = 1; if ((u.welcomeLeft || 0) > 3) u.welcomeLeft = 3;
}
function syncSpins(u) {
  if (!u.welcomeG) { u.welcomeG = 1; u.welcomeLeft = 3; u.chestAt = 0; }     // everyone, now and later, starts with 3 chests; the 24h clock starts when they open the 3rd
  const n = TIER_AT.filter(l => realLv(u) >= l).length; u.tierSpinG = u.tierSpinG || 0;
  while (u.tierSpinG < n) { u.tierSpinG++; u.bonusSpins = (u.bonusSpins || 0) + u.tierSpinG; }   // reaching tier n gives n spins
}
const dailyNext = u => u.chestAt ? u.chestAt + CHEST_MS : 0;   // clock only runs once the 3 welcome chests are all opened
const dailyReady = u => (u.welcomeLeft || 0) <= 0 && !!u.chestAt && Date.now() >= dailyNext(u);
function spinView(u) {
  const gate = spinGate(u), w = gate ? (u.welcomeLeft || 0) : 0, bo = gate ? (u.bonusSpins || 0) : 0, d = gate && dailyReady(u) ? 1 : 0;
  return { ready: w + bo + d > 0, welcome: w, bonus: bo, daily: d, total: w + bo + d, next: gate ? dailyNext(u) : WHEEL_START, start: WHEEL_START, test: isCreator(u) && Date.now() < WHEEL_START };
}
function useSpin(u) {
  if ((u.welcomeLeft || 0) > 0) { u.welcomeLeft--; if (u.welcomeLeft === 0) u.chestAt = Date.now(); }   // opening the 3rd welcome chest starts the 24h ticker
  else if ((u.bonusSpins || 0) > 0) u.bonusSpins--;
  else u.chestAt = Date.now();
}
/* ---- coins + XP boosters ---- */
const baseXp = u => Lv.xpOf(u, gst, gxs) - (u.xpBonus || 0);
const playCoins = u => Math.floor(Math.max(0, baseXp(u)) / 10);                  // playing earns coins automatically: 1 per 10 XP of play

/* ---- Items: avatar colors, app backgrounds, bottlecap colors. Unlocked three ways: free, a battle pass level (free or Premium track), or bought with bottlecaps ---- */
const ITEMS0 = [
  { id: 'a_royal', k: 'ava', n: 'Royal', c: '#3d7bff', free: 1 }, { id: 'a_sky', k: 'ava', n: 'Sky', c: '#38bdf8', free: 1 }, { id: 'a_slate', k: 'ava', n: 'Slate', c: '#94a3b8', free: 1 }, { id: 'a_snow', k: 'ava', n: 'Snow', c: '#f5f5f4', free: 1 },
  { id: 'a_teal', k: 'ava', n: 'Teal', c: '#22d3ee', pass: [3, 'free'] }, { id: 'a_indigo', k: 'ava', n: 'Indigo', c: '#6366f1', pass: [6, 'free'] }, { id: 'a_violet', k: 'ava', n: 'Violet', c: '#a855f7', pass: [9, 'prem'] },
  { id: 'a_mint', k: 'ava', n: 'Mint', c: '#21e29a', pass: [13, 'free'] }, { id: 'a_gold', k: 'ava', n: 'Gold', c: '#ffb21f', pass: [20, 'prem'] }, { id: 'a_lime', k: 'ava', n: 'Lime', c: '#a3e635', price: 1500 },
  { id: 'a_orange', k: 'ava', n: 'Orange', c: '#ff6a3d', price: 2000 }, { id: 'a_red', k: 'ava', n: 'Red', c: '#ff2e4d', price: 2000 }, { id: 'a_pink', k: 'ava', n: 'Pink', c: '#ec4899', price: 2500 },
  { id: 'b_navy', k: 'bg', n: 'Navy', c: '#050a1e', g: '#2b5cff', free: 1 }, { id: 'b_midnight', k: 'bg', n: 'Midnight', c: '#02040f', g: '#1a2a80', free: 1 },
  { id: 'b_ocean', k: 'bg', n: 'Ocean', c: '#03121f', g: '#0fa3c9', pass: [5, 'free'] }, { id: 'b_slate', k: 'bg', n: 'Storm', c: '#0a0f1a', g: '#64748b', pass: [15, 'free'] },
  { id: 'b_forest', k: 'bg', n: 'Forest', c: '#04130c', g: '#21e29a', pass: [25, 'prem'] }, { id: 'b_violet', k: 'bg', n: 'Nebula', c: '#0d0620', g: '#a855f7', pass: [35, 'prem'] },
  { id: 'b_gold', k: 'bg', n: 'Gold Rush', c: '#120d02', g: '#ffc861', pass: [50, 'prem'] }, { id: 'b_aurora', k: 'bg', n: 'Aurora', c: '#03121a', g: '#22d3ee', pass: [60, 'free'] },
  { id: 'b_royal', k: 'bg', n: 'Royal', c: '#060b2e', g: '#5a4bff', price: 3000 }, { id: 'b_crimson', k: 'bg', n: 'Crimson', c: '#14040a', g: '#ff2e4d', price: 4000 },
  { id: 'b_sunset', k: 'bg', n: 'Sunset', c: '#160808', g: '#ff8a3d', price: 6000 }, { id: 'b_void', k: 'bg', n: 'Void', c: '#000000', g: '#334155', price: 10000 },
  { id: 'n_white', k: 'name', n: 'White', c: '#ffffff', free: 1 }, { id: 'n_sky', k: 'name', n: 'Sky', c: '#7fc4ff', free: 1 }, { id: 'n_mint', k: 'name', n: 'Mint', c: '#7dffcb', pass: [7, 'free'] },
  { id: 'n_gold', k: 'name', n: 'Gold', c: '#ffc861', pass: [17, 'free'] }, { id: 'n_pink', k: 'name', n: 'Pink', c: '#ff8ad8', pass: [27, 'prem'] }, { id: 'n_orange', k: 'name', n: 'Blaze', c: '#ff8a3d' }, { id: 'n_red', k: 'name', n: 'Ruby', c: '#ff4d68' },
  { id: 'n_violet', k: 'name', n: 'Royal Purple', c: '#b36bff', pass: [37, 'prem'] }, { id: 'n_ice', k: 'name', n: 'Frost', c: '#c8f1ff' }, { id: 'n_fire', k: 'name', n: 'Inferno', c: '#ff6a3d', pass: [55, 'prem'] }, { id: 'n_rainbow', k: 'name', n: 'Rainbow', c: '#ff8ad8' }, { id: 'n_aurora', k: 'name', n: 'Aurora', c: '#22d3ee', pass: [65, 'prem'] },
  { id: 'a_coral', k: 'ava', n: 'Coral', c: '#ff7a6b', pass: [11, 'free'] }, { id: 'a_peach', k: 'ava', n: 'Peach', c: '#ffb38a' }, { id: 'a_lilac', k: 'ava', n: 'Lilac', c: '#c4b5fd', pass: [22, 'free'] }, { id: 'a_emerald', k: 'ava', n: 'Emerald', c: '#10b981' },
  { id: 'a_cobalt', k: 'ava', n: 'Cobalt', c: '#1d4ed8', pass: [30, 'prem'] }, { id: 'a_magenta', k: 'ava', n: 'Magenta', c: '#d946ef' }, { id: 'a_crimson', k: 'ava', n: 'Crimson', c: '#be123c', pass: [45, 'prem'] }, { id: 'a_cyan', k: 'ava', n: 'Electric', c: '#06b6d4' },
  { id: 'a_galaxy', k: 'ava', n: 'Galaxy', c: '#6d28d9', fx: 1, pass: [150, 'prem'] }, { id: 'a_lava', k: 'ava', n: 'Magma', c: '#ff5a1f', fx: 1 }, { id: 'a_chrome', k: 'ava', n: 'Chrome', c: '#cbd5e1', fx: 1, pass: [300, 'prem'] }, { id: 'a_prism', k: 'ava', n: 'Prism', c: '#ff8ad8', fx: 1 }, { id: 'a_glitch', k: 'ava', n: 'Glitch', c: '#22d3ee', fx: 1, pass: [500, 'prem'] },
  { id: 'b_teal', k: 'bg', n: 'Lagoon', c: '#021a1a', g: '#14b8a6' }, { id: 'b_plum', k: 'bg', n: 'Plum', c: '#14061a', g: '#d946ef' }, { id: 'b_ember', k: 'bg', n: 'Ember', c: '#140a04', g: '#f97316' }, { id: 'b_arctic', k: 'bg', n: 'Arctic', c: '#04141f', g: '#7dd3fc', pass: [45, 'free'] },
  { id: 'b_jade', k: 'bg', n: 'Jade', c: '#031410', g: '#34d399', pass: [75, 'prem'] }, { id: 'b_bloodmoon', k: 'bg', n: 'Blood Moon', c: '#120206', g: '#e11d48' },
  { id: 'b_prism', k: 'bg', n: 'Prism Storm', c: '#07061c', g: '#8b5cf6', fx: 1, pass: [200, 'prem'] }, { id: 'b_lavalamp', k: 'bg', n: 'Lava Lamp', c: '#160604', g: '#ff5a1f', fx: 1 }, { id: 'b_stars', k: 'bg', n: 'Starfield', c: '#02030d', g: '#6aa8ff', fx: 1, pass: [400, 'prem'] }, { id: 'b_synth', k: 'bg', n: 'Synthwave', c: '#0d0221', g: '#ff3df0', fx: 1 },
  { id: 'n_lime', k: 'name', n: 'Lime', c: '#b6f25c', pass: [12, 'free'] }, { id: 'n_peach', k: 'name', n: 'Peach', c: '#ffc6a0' }, { id: 'n_cyan', k: 'name', n: 'Electric', c: '#22d3ee', pass: [47, 'free'] }, { id: 'n_coral', k: 'name', n: 'Coral', c: '#ff7a6b' }, { id: 'n_lav', k: 'name', n: 'Lavender', c: '#c4b5fd' },
  { id: 'n_emerald', k: 'name', n: 'Emerald Glow', c: '#2bf09a', pass: [85, 'prem'] }, { id: 'n_neon', k: 'name', n: 'Neon Pink', c: '#ff3df0' }, { id: 'n_toxic', k: 'name', n: 'Toxic', c: '#b6ff2e' },
  { id: 'n_glitch', k: 'name', n: 'Glitch', c: '#ffffff', fx: 1, pass: [250, 'prem'] }, { id: 'n_plasma', k: 'name', n: 'Plasma', c: '#ff3df0', fx: 1 }, { id: 'n_liquid', k: 'name', n: 'Liquid Gold', c: '#ffc861', fx: 1, pass: [450, 'prem'] }, { id: 'n_void', k: 'name', n: 'Voidlight', c: '#c4b5fd', fx: 1 },
  { id: 'c_teal', k: 'cap', n: 'Teal cap', c: '#2dd4bf', pass: [14, 'free'] }, { id: 'c_orange', k: 'cap', n: 'Orange cap', c: '#ff9f43' }, { id: 'c_bronze', k: 'cap', n: 'Bronze cap', c: '#d08a4a', pass: [33, 'free'] }, { id: 'c_pink', k: 'cap', n: 'Pink cap', c: '#ff8ad8' }, { id: 'c_onyx', k: 'cap', n: 'Onyx cap', c: '#1f2937', pass: [90, 'prem'] },
  { id: 'c_holo', k: 'cap', n: 'Holo cap', c: '#7dffcb', fx: 1 }, { id: 'c_molten', k: 'cap', n: 'Molten cap', c: '#ff5a1f', fx: 1, pass: [350, 'prem'] },
  { id: 'th_inferno', k: 'bg', n: 'Inferno', c: '#0b0302', g: '#ff4d1a', fx: 1, th: {a: '#ff7a33', b: '#b3200c', cap: ['#ffe2a8', '#ff7a1f', '#8a1a00'], hue: 20}, pass: [300, 'prem'] },
  { id: 'th_glacier', k: 'bg', n: 'Glacier', c: '#02101c', g: '#58c8ff', fx: 1, th: {a: '#7fe0ff', b: '#1f6fd0', cap: ['#eafcff', '#7fe0ff', '#1f6fd0'], hue: 200} },
  { id: 'th_emerald', k: 'bg', n: 'Emerald Dynasty', c: '#021209', g: '#2bf09a', fx: 1, th: {a: '#39f0a0', b: '#0a7a45', cap: ['#d6ffe9', '#2bf09a', '#0a7a45'], hue: 150}, pass: [500, 'prem'] },
  { id: 'th_royal', k: 'bg', n: 'Royal Gold', c: '#0c0802', g: '#ffc861', fx: 1, th: {a: '#ffd987', b: '#b87410', cap: ['#fff3c4', '#ffc861', '#a8660f'], hue: 42} },
  { id: 'th_neon', k: 'bg', n: 'Neon Nights', c: '#0a0220', g: '#ff3df0', fx: 1, th: {a: '#ff5cf0', b: '#6a1bd6', cap: ['#ffd6fb', '#ff3df0', '#5b1aa8'], hue: 300}, pass: [700, 'prem'] },
  { id: 'c_blue', k: 'cap', n: 'Navy cap', c: '#3d7bff', free: 1 }, { id: 'c_silver', k: 'cap', n: 'Silver cap', c: '#cbd5e1', pass: [8, 'free'] }, { id: 'c_gold', k: 'cap', n: 'Gold cap', c: '#ffc861', pass: [18, 'prem'] },
  { id: 'c_red', k: 'cap', n: 'Red cap', c: '#ff4d68', price: 1500 }, { id: 'c_green', k: 'cap', n: 'Green cap', c: '#2bf09a', price: 1500 }, { id: 'c_purple', k: 'cap', n: 'Purple cap', c: '#a855f7', pass: [40, 'prem'] },
  { id: 'c_rainbow', k: 'cap', n: 'Rainbow cap', c: '#ff8ad8', price: 8000 }
];
const THEMES = [{"id": "th_midnight", "n": "Midnight", "r": "common", "c": "#02040f", "g": "#4a63ff", "a": "#7b8cff", "b": "#2f3fb8", "cap": ["#dfe4ff", "#7b8cff", "#2f3fb8"], "hue": 232, "fx": "stars", "pass_": null, "free": true}, {"id": "th_slate", "n": "Storm", "r": "common", "c": "#0a0f1a", "g": "#64748b", "a": "#9fb0c8", "b": "#52627a", "cap": ["#eef2f7", "#9fb0c8", "#52627a"], "hue": 212, "fx": "rain", "pass_": [15, "free"], "free": false}, {"id": "th_lagoon", "n": "Lagoon", "r": "common", "c": "#021a1a", "g": "#14b8a6", "a": "#2dd4bf", "b": "#0f766e", "cap": ["#d2fff6", "#2dd4bf", "#0f766e"], "hue": 174, "fx": "bubbles", "pass_": null, "free": false}, {"id": "th_clay", "n": "Clay", "r": "common", "c": "#140a06", "g": "#fb7d5b", "a": "#ff9a7a", "b": "#b5482a", "cap": ["#ffe0d4", "#ff9a7a", "#8e3216"], "hue": 14, "fx": "dust", "pass_": [25, "free"], "free": false}, {"id": "th_moss", "n": "Moss", "r": "common", "c": "#060e05", "g": "#84cc16", "a": "#a3e635", "b": "#4d7c0f", "cap": ["#efffc4", "#a3e635", "#3f6212"], "hue": 86, "fx": "curtain", "pass_": null, "free": false}, {"id": "th_ocean", "n": "Deep Ocean", "r": "rare", "c": "#03121f", "g": "#0fa3c9", "a": "#38c6ee", "b": "#0a6e94", "cap": ["#d6f6ff", "#38c6ee", "#0a6e94"], "hue": 195, "fx": "waves", "pass_": [45, "free"], "free": false}, {"id": "th_plum", "n": "Plum", "r": "rare", "c": "#14061a", "g": "#d946ef", "a": "#e879f9", "b": "#86198f", "cap": ["#fbd9ff", "#e879f9", "#86198f"], "hue": 292, "fx": "sparks", "pass_": null, "free": false}, {"id": "th_ember", "n": "Ember", "r": "rare", "c": "#140a04", "g": "#f97316", "a": "#fb923c", "b": "#b45309", "cap": ["#ffe4c7", "#fb923c", "#92400e"], "hue": 27, "fx": "embers", "pass_": null, "free": false}, {"id": "th_arctic", "n": "Arctic", "r": "rare", "c": "#04141f", "g": "#7dd3fc", "a": "#a5e4ff", "b": "#2f86b8", "cap": ["#effaff", "#a5e4ff", "#2f86b8"], "hue": 200, "fx": "snow", "pass_": null, "free": false}, {"id": "th_blood", "n": "Blood Moon", "r": "rare", "c": "#120206", "g": "#e11d48", "a": "#fb4d6d", "b": "#9f1239", "cap": ["#ffd0da", "#fb4d6d", "#7f0f2c"], "hue": 348, "fx": "lava", "pass_": null, "free": false}, {"id": "th_jade", "n": "Jade", "r": "epic", "c": "#031410", "g": "#34d399", "a": "#4ee8b0", "b": "#0f8a63", "cap": ["#d4fff0", "#4ee8b0", "#0b6a4c"], "hue": 160, "fx": "curtain", "pass_": [75, "prem"], "free": false}, {"id": "th_nebula", "n": "Nebula", "r": "epic", "c": "#0d0620", "g": "#a855f7", "a": "#c084fc", "b": "#6b21a8", "cap": ["#f0dcff", "#c084fc", "#581c87"], "hue": 272, "fx": "stars", "pass_": [120, "prem"], "free": false}, {"id": "th_goldrush", "n": "Gold Rush", "r": "epic", "c": "#120d02", "g": "#ffc861", "a": "#ffd987", "b": "#b47a14", "cap": ["#fff3c4", "#ffd987", "#8a5a08"], "hue": 44, "fx": "dust", "pass_": [150, "prem"], "free": false}, {"id": "th_toxic", "n": "Toxic", "r": "epic", "c": "#07100a", "g": "#b6ff2e", "a": "#c6ff5c", "b": "#5a9a00", "cap": ["#f2ffc9", "#c6ff5c", "#3f6b00"], "hue": 78, "fx": "bubbles", "pass_": null, "free": false}, {"id": "th_rose", "n": "Rosewood", "r": "epic", "c": "#160610", "g": "#ff5ca8", "a": "#ff86be", "b": "#a01d5a", "cap": ["#ffd9ec", "#ff86be", "#80123f"], "hue": 330, "fx": "sparks", "pass_": null, "free": false}, {"id": "th_inferno", "n": "Inferno", "r": "legendary", "c": "#0b0302", "g": "#ff4d1a", "a": "#ff7a33", "b": "#b3200c", "cap": ["#ffe2a8", "#ff7a1f", "#8a1a00"], "hue": 20, "fx": "embers", "pass_": [300, "prem"], "free": false}, {"id": "th_glacier", "n": "Glacier", "r": "legendary", "c": "#02101c", "g": "#58c8ff", "a": "#7fe0ff", "b": "#1f6fd0", "cap": ["#eafcff", "#7fe0ff", "#1f6fd0"], "hue": 200, "fx": "snow", "pass_": null, "free": false}, {"id": "th_emerald", "n": "Emerald Dynasty", "r": "legendary", "c": "#021209", "g": "#2bf09a", "a": "#39f0a0", "b": "#0a7a45", "cap": ["#d6ffe9", "#2bf09a", "#0a7a45"], "hue": 150, "fx": "curtain", "pass_": [500, "prem"], "free": false}, {"id": "th_royal", "n": "Royal Gold", "r": "legendary", "c": "#0c0802", "g": "#ffc861", "a": "#ffd987", "b": "#b87410", "cap": ["#fff3c4", "#ffc861", "#a8660f"], "hue": 42, "fx": "dust", "pass_": null, "free": false}, {"id": "th_neon", "n": "Neon Nights", "r": "legendary", "c": "#0a0220", "g": "#ff3df0", "a": "#ff5cf0", "b": "#6a1bd6", "cap": ["#ffd6fb", "#ff3df0", "#5b1aa8"], "hue": 300, "fx": "grid", "pass_": [700, "prem"], "free": false}, {"id": "th_space", "n": "Deep Space", "r": "legendary", "c": "#02030d", "g": "#6aa8ff", "a": "#9cc4ff", "b": "#3b5fd6", "cap": ["#e8f1ff", "#9cc4ff", "#2a45a8"], "hue": 222, "fx": "stars", "pass_": [600, "prem"], "free": false}, {"id": "th_phoenix", "n": "Phoenix", "r": "champion", "c": "#1a0400", "g": "#ff5a1f", "a": "#ffa23a", "b": "#d41f0a", "cap": ["#fff3b0", "#ffb02e", "#c2200a"], "hue": 22, "fx": "phoenix", "pass_": null, "free": false}, {"id": "th_zero", "n": "Absolute Zero", "r": "champion", "c": "#020b1c", "g": "#5ee7ff", "a": "#9af0ff", "b": "#2a7fe8", "cap": ["#f0fdff", "#7fe7ff", "#2a7fe8"], "hue": 192, "fx": "zero", "pass_": null, "free": false}, {"id": "th_thunder", "n": "Thunderlord", "r": "champion", "c": "#0a0420", "g": "#8b5cff", "a": "#b79cff", "b": "#5b21d6", "cap": ["#f3ecff", "#a78bfa", "#5b21d6"], "hue": 262, "fx": "thunder", "pass_": null, "free": false}].map(t => ({ ...t, pass: t.pass_ }));      // every background is a full-app theme; each one also comes as a bundle with a matching avatar color, name color and bottlecap
const ITEMS = ITEMS0.filter(d => d.k !== 'bg' || d.id === 'b_navy').concat(...THEMES.map(t => [
  { id: t.id, k: 'bg', n: t.n, c: t.c, g: t.g, fx: 1, th: { a: t.a, b: t.b, cap: t.cap, hue: t.hue, fx: t.fx, ...(t.r === 'champion' ? { art: t.id.slice(3) } : {}) }, rr: t.r, ...(t.free ? { free: 1 } : {}), ...(t.pass ? { pass: t.pass } : {}) },
  { id: 'tha_' + t.id.slice(3), k: 'ava', n: t.n, c: t.a, rr: t.r, bundle: t.id },
  { id: 'thn_' + t.id.slice(3), k: 'name', n: t.n, c: t.a, rr: t.r, bundle: t.id },
  { id: 'thc_' + t.id.slice(3), k: 'cap', n: t.n + ' cap', c: t.cap[1], pal: t.cap, rr: t.r, bundle: t.id }
]));
const ITEM_R = { th_inferno: 'champion', th_glacier: 'champion', th_emerald: 'champion', th_royal: 'champion', th_neon: 'champion', a_coral: 'common', a_peach: 'common', a_lilac: 'rare', a_emerald: 'rare', a_cobalt: 'rare', a_magenta: 'epic', a_crimson: 'epic', a_cyan: 'epic', a_galaxy: 'legendary', a_lava: 'legendary', a_chrome: 'legendary', a_prism: 'legendary', a_glitch: 'legendary',
  b_teal: 'common', b_plum: 'rare', b_ember: 'rare', b_arctic: 'rare', b_jade: 'epic', b_bloodmoon: 'epic', b_prism: 'legendary', b_lavalamp: 'legendary', b_stars: 'legendary', b_synth: 'legendary',
  n_lime: 'common', n_peach: 'common', n_cyan: 'rare', n_coral: 'rare', n_lav: 'rare', n_emerald: 'epic', n_neon: 'epic', n_toxic: 'epic', n_glitch: 'legendary', n_plasma: 'legendary', n_liquid: 'legendary', n_void: 'legendary',
  c_teal: 'common', c_orange: 'common', c_bronze: 'rare', c_pink: 'rare', c_onyx: 'epic', c_holo: 'legendary', c_molten: 'legendary', n_mint: 'common', n_orange: 'common', n_gold: 'rare', n_pink: 'rare', n_red: 'rare', n_ice: 'rare', n_violet: 'epic', n_fire: 'epic', n_aurora: 'epic', n_rainbow: 'legendary', a_teal: 'common', a_indigo: 'common', a_lime: 'common', a_violet: 'rare', a_mint: 'rare', a_orange: 'rare', a_red: 'rare', a_gold: 'epic', a_pink: 'epic',
  b_ocean: 'common', b_slate: 'rare', b_royal: 'rare', b_forest: 'epic', b_crimson: 'epic', b_violet: 'epic', b_aurora: 'epic', b_sunset: 'legendary', b_gold: 'legendary', b_void: 'legendary',
  c_silver: 'common', c_red: 'common', c_green: 'common', c_gold: 'rare', c_purple: 'epic', c_rainbow: 'legendary' };
const TIER_PRICE = { common: 900, rare: 2400, epic: 6000, legendary: 20000, champion: 60000 };
ITEMS.forEach((d, i) => { d.r = d.free ? 'common' : (d.rr || ITEM_R[d.id] || 'common'); if (!d.free) d.price = TIER_PRICE[d.r] + 15 * i; });      // every priced item has its own price
const ITEM_DEF = Object.fromEntries(ITEMS.map(i => [i.id, i])), ITEM_DEFAULT = { ava: 'a_royal', bg: 'b_navy', cap: 'c_blue', name: 'n_white' };
const itemOwned = (u, id) => { const d = ITEM_DEF[id]; if (!d) return false; if (d.free || isCreator(u) || (u.itemsBought || []).includes(id)) return true; return !!(d.pass && realLv(u) >= d.pass[0] && (d.pass[1] !== 'prem' || hasPremium(u))); };
const itemSel = u => { const s = u.itemSel || {}, o = {}; for (const k in ITEM_DEFAULT) o[k] = s[k] && itemOwned(u, s[k]) ? s[k] : ITEM_DEFAULT[k]; return o; };
const itemsView = u => ITEMS.map(d => ({ id: d.id, k: d.k, n: d.n, c: d.c, g: d.g || null, fx: !!d.fx, th: d.th || null, pal: d.pal || null, bundle: d.bundle || null, price: d.price || 0, r: d.r, pass: d.pass || null, free: !!d.free, own: itemOwned(u, d.id) }));

/* ---- Emotes: funny face reactions sent mid-game; everyone in the room sees a side popup ---- */
const EMOTES = [
  ['e_smile', 'Cheers', 'common', 'free'], ['e_laugh', 'LOL', 'common', 'free'], ['e_wink', 'Wink', 'common', 'free'], ['e_cool', 'Cool', 'common', 'free'],
  ['e_tongue', 'Bleh', 'common', [4, 'free']], ['e_sweat', 'Yikes', 'common'], ['e_cry', 'Waah', 'common', [11, 'free']], ['e_sleep', 'Zzz', 'common'],
  ['e_angry', 'Grr', 'rare', [16, 'free']], ['e_drunk', 'Wasted', 'rare'], ['e_heart', 'Love It', 'rare', [28, 'free']], ['e_shock', 'No Way', 'rare'], ['e_smirk', 'Smug', 'rare'], ['e_tears', 'Tears of Joy', 'rare'], ['e_nerd', 'Actually', 'rare'], ['e_party', 'Party Time', 'rare', [22, 'prem']],
  ['e_money', 'Cha-Ching', 'epic', [30, 'prem']], ['e_skull', 'Dead', 'epic'], ['e_fire', 'On Fire', 'epic', [45, 'prem']], ['e_ghost', 'Boo', 'epic'], ['e_star', 'Starstruck', 'epic'], ['e_dizzy', 'Spinning', 'epic'],
  ['e_king', 'Big King', 'legendary', [70, 'prem']], ['e_devil', 'Naughty', 'legendary'], ['e_angel', 'Holy Shot', 'legendary'],
  ['e_grin', 'Haha', 'common', [2, 'free']], ['e_aww', 'Aww', 'common'], ['e_meh', 'Meh', 'common', [9, 'free']], ['e_oops', 'Oops', 'common'], ['e_chill', 'Chill', 'common', [14, 'free']], ['e_pout', 'Hmph', 'common'], ['e_yum', 'Yum', 'common'],
  ['e_inlove', 'Smitten', 'rare', [24, 'free']], ['e_boss', 'Boss', 'rare'], ['e_sick', 'Queasy', 'rare'], ['e_scream', 'Aaah', 'rare', [34, 'prem']], ['e_toast', 'Bottoms Up', 'rare'], ['e_sneaky', 'Sneaky', 'rare'], ['e_salty', 'Salty', 'rare'],
  ['e_rich', 'Big Spender', 'epic', [60, 'prem']], ['e_alien', 'Alien', 'epic'], ['e_zombie', 'Brains', 'epic'], ['e_lit', 'Lit', 'epic'], ['e_frozen', 'Frozen', 'epic', [95, 'prem']], ['e_wizard', 'Spell', 'epic'],
  ['e_demon', 'Hellfire', 'legendary', [200, 'prem']], ['e_cosmic', 'Cosmic', 'legendary'], ['e_deity', 'Deity', 'legendary', [350, 'prem']], ['e_baller', 'Gold Baller', 'legendary'], ['e_meltdown', 'Meltdown', 'legendary'],
  ['e_spill', 'Spilled It', 'epic'], ['e_cheers', 'Cheers!', 'rare', [18, 'free']], ['e_chug', 'Chug Chug', 'epic'], ['e_hatch', 'Down The Hatch', 'rare'], ['e_foam', 'Foam Stache', 'rare'], ['e_burp', 'Big Burp', 'epic'], ['e_sloshed', 'Sloshed', 'epic'], ['e_pour', 'Pour One Out', 'epic'],
  ['e_fountain', 'Fountain', 'legendary', [250, 'prem']], ['e_shotgun', 'Shotgun It', 'legendary'], ['e_round', 'My Round', 'legendary'], ['e_lastcall', 'Last Call', 'epic'], ['e_hangover', 'Hangover', 'epic'], ['e_drunkdial', 'Drunk Dial', 'rare'], ['e_dontspill', 'Don\u2019t Spill', 'rare'],
  ['e_skill', 'Skill Issue', 'rare'], ['e_ratio', 'Ratio', 'rare'], ['e_cope', 'Cope', 'epic'], ['e_sheesh', 'Sheesh', 'epic', [52, 'prem']], ['e_bozo', 'Bozo', 'epic'], ['e_gg', 'GG EZ', 'rare', [38, 'free']], ['e_takel', 'Take The L', 'epic'], ['e_sus', 'Sus', 'rare'],
  ['e_cryabout', 'Cry About It', 'epic'], ['e_wheeze', 'Wheeze', 'epic'], ['e_lmao', 'LMAOOO', 'legendary'], ['e_clapback', 'Clapback', 'epic'], ['e_rip', 'RIP Bozo', 'legendary'], ['e_nope', 'Nope', 'rare'], ['e_cook', 'Let Him Cook', 'legendary'],
  ['e_mind', 'Mind Blown', 'epic', [100, 'prem']], ['e_rage', 'Rage Quit', 'legendary'], ['e_ghosted', 'Ghosted', 'epic'], ['e_abduct', 'Take Me Away', 'epic'], ['e_drama', 'Popcorn', 'rare', [26, 'free']], ['e_moon', 'To The Moon', 'epic'], ['e_zap', 'Zapped', 'epic'], ['e_nuked', 'Nuked', 'legendary'],
  ['e_siren', 'Emergency', 'epic'], ['e_goat', 'The Goat', 'legendary', [600, 'prem']], ['e_dj', 'DJ Bargo', 'epic'], ['e_mic', 'Mic Drop', 'legendary'], ['e_ko', 'K.O.', 'epic'], ['e_snore', 'Snoring', 'rare'], ['e_mwah', 'Mwahaha', 'epic'], ['e_smooch', 'Smooch', 'rare'],
  ['e_roast', 'Roasted', 'epic'], ['e_winner', 'Winner', 'epic'], ['e_rain', 'Make It Rain', 'legendary'], ['e_ultra', 'Ultra Legend', 'legendary', [750, 'prem']]
].map((e, i) => ({ id: e[0], n: e[1], r: e[2], free: e[3] === 'free', pass: Array.isArray(e[3]) ? e[3] : null, price: e[3] === 'free' ? 0 : ({ common: 700, rare: 2000, epic: 5000, legendary: 16000 }[e[2]] + 25 * i) }));
const EMOTE_DEF = Object.fromEntries(EMOTES.map(e => [e.id, e]));
const emoteOwned = (u, id) => { const d = EMOTE_DEF[id]; if (!d) return false; if (d.free || isCreator(u) || (u.emotesBought || []).includes(id)) return true; return !!(d.pass && realLv(u) >= d.pass[0] && (d.pass[1] !== 'prem' || hasPremium(u))); };
const emoSelOf = u => { const own = EMOTES.filter(e => emoteOwned(u, e.id)).map(e => e.id); if (!Array.isArray(u.emoSel)) return own.slice(0, 5); return u.emoSel.filter(id => own.includes(id)).slice(0, 5); };
const emotesView = u => EMOTES.map(e => ({ id: e.id, n: e.n, r: e.r, price: e.price, pass: e.pass, free: e.free, own: emoteOwned(u, e.id) }));
function dayPick(salt, pool, n) {       // the same picks for everyone all day (US Eastern day)
  let h = 2166136261; for (const ch of etParts().key + salt) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const a = pool.slice(), out = []; while (out.length < n && a.length) { h = Math.imul(h ^ 0x9e3779b9, 16777619) >>> 0; h ^= h >>> 15; out.push(a.splice(h % a.length, 1)[0]); } return out;
}
const DAILY_OFF = 0.8;
const BUNDLE_PRICE = 250;
const bundleItems = tid => ITEMS.filter(d => d.id === tid || d.bundle === tid);
const BUNDLE_COST = { common: 250, rare: 600, epic: 1500, legendary: 4000, champion: 10000 };
const dayNum = () => { const [y, m, d] = etParts().key.split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
const byRar = r => THEMES.filter(t => t.r === r);      // every day: one common, one rare and one epic theme pack; every 5th day the epic is a legendary; every 20th day a champion
const dailyPicks = () => { const n = dayNum(), top = n % 20 === 0 ? 'champion' : n % 5 === 0 ? 'legendary' : 'epic'; return { top, bundles: [dayPick('bc', byRar('common'), 1)[0], dayPick('br', byRar('rare'), 1)[0], dayPick('bt' + top, byRar(top), 1)[0]] }; };
const shopDaily = u => ({ price: BUNDLE_PRICE, bundles: dailyPicks().bundles.map(t => { const L = bundleItems(t.id); return { id: t.id, n: t.n, r: t.r, price: BUNDLE_COST[t.r], items: L.map(d => d.id), own: L.every(d => itemOwned(u, d.id)) }; }) });
/* ---- premium track + cosmetics (premium and cosmetics are given by the creator for now) ---- */
const SETS = ['ember', 'glacier', 'volt', 'void', 'aurora', 'crown'];      // matching ring + level bubble sets, unlocked on the premium track
const COS_B = SETS.concat(['wood', 'grass', 'snake', 'zebra', 'leopard', 'tiger', 'camo', 'carbon', 'marble', 'lava', 'ice', 'galaxy', 'neon', 'gold', 'brick', 'waves']);
const COS_L = SETS.concat(['gold', 'emerald', 'ruby', 'sapphire', 'amethyst', 'neon', 'flame', 'frost', 'rainbow', 'obsidian']);
const COS_ALL = COS_B.map(x => 'b:' + x).concat(COS_L.map(x => 'l:' + x));
const PREM_COS_OLD = [[8, 'l:ember'], [10, 'b:ember'], [15, 'l:glacier'], [20, 'b:glacier'], [30, 'l:volt'], [35, 'b:volt'], [45, 'l:void'], [50, 'b:void'], [60, 'l:aurora'], [65, 'b:aurora'], [75, 'l:crown'], [75, 'b:crown']];
const PREM_COS = [];      // the premium track no longer hands out rings or bubbles
const PACKS = [{ id: 'p1', price: '0.99', gems: 1000, bonus: 200 }, { id: 'p2', price: '4.99', gems: 5000, bonus: 1100 }, { id: 'p3', price: '11.99', gems: 13000, bonus: 2000 }, { id: 'p4', price: '24.99', gems: 28000, bonus: 6000, snipe: true }];
const GAME_LOCK = { tower: 30, kings: 45 }, GAME_PRICE = 4000, GAME_ALL = 7500;      // games locked behind the pass: free at this premium level, or pay gems
const GATE_START = +process.env.GATE_START_MS || Date.UTC(2027, 0, 4, 5);        // the pass locks start Monday Jan 4 2027 (US Eastern midnight); until then every game is open
const gamesOwned = u => (Date.now() < GATE_START || isCreator(u)) ? Object.keys(GAME_LOCK) : (Array.isArray(u.games) ? u.games : []).filter(x => GAME_LOCK[x]);
const PREM_PRICE = 11000, PLUS_PRICE = 20000, skipCost = i => i <= 20 ? 450 : i <= 40 ? 800 : i <= 75 ? 1200 : 1500;      // bottlecaps to skip INTO level i
const premChestAt = L => (L % 5 || L > 75) ? null : L === 75 ? 'champion' : (L === 25 || L === 50) ? 'legendary' : ((L / 5) % 2 ? 'rare' : 'epic');      // premium: a chest every 5 levels, rare and epic taking turns
const freeChestAt = L => L === 50 ? 'rare' : L === 75 ? 'epic' : null;                                          // free track: a chest every 10 levels (random tier) with these two set
const hasPremium = u => !!u.premium;
const cosOwned = u => (Array.isArray(u.cosOwn) ? u.cosOwn.filter(x => COS_ALL.includes(x)) : []);
const cosShown = (u, k) => { const id = k === 'b' ? u.cosBorder : u.cosLevel; return id && cosOwned(u).includes(k + ':' + id) ? id : null; };
function refundJoe(u) {                  // one-time: gives joe back what he paid for Premium and Premium+ at the old prices
  if (key(u.username) !== 'joe' || u.refund1) return; u.refund1 = 1;
  const amt = (u.premium ? 15000 : 0) + (u.plusCard ? 25000 : 0); if (!amt) return;
  u.coinSpent = (u.coinSpent || 0) - amt; u.premium = false; u.plusCard = 0; u.premG2 = 0;
  if (Array.isArray(u.cards)) u.cards = u.cards.filter(c => c.id !== 'asshole');
}
/* ---- objectives: 10 progression stages, 3 daily tasks, and Season 1 (6 games x 4). None of them involve drinking ---- */
const XPW_MAX = 1500, XPW_DAILY = 3;         // one spin costs at most 1,500 bottlecaps, three spins a day
const XPW_K = 0.133 / 3;   // top slice (3:1) pays 0.133 XP per gem (38% of the old 0.35); every other slice scales from it
const XPW_LAYOUT = [{ t: 'xp', m: .5, w: 18 }, { t: 'xp', m: 2, w: 6 }, { t: 'rare', w: 10 }, { t: 'xp', m: .75, w: 16 }, { t: 'xp', m: 4, w: 4 }, { t: 'pass', w: 2 }, { t: 'xp', m: 1, w: 14 }, { t: 'xp', m: 3, w: 5 }, { t: 'epic', w: 5 }, { t: 'xp', m: 1.25, w: 10 }, { t: 'xp', m: 6, w: 2 }, { t: 'xp', m: 1.5, w: 8 }];   // 12 equal slices; odds: Premium pass 2%, rare chest 10%, epic chest 5%, XP slices share the other 83%
const XPW_PASS_DUP_XP = 250;                                   // someone who already owns the pass gets this instead
const xpwT = bet => Math.max(0, Math.min(1, Math.log(bet / 50) / Math.log(XPW_MAX / 50)));      // 0 = smallest bet, 1 = biggest
const xpwChest = (kind, bet) => { const t = xpwT(bet); return kind === 'rare' ? { xp: Math.round(15 + 70 * t), caps: 5 * Math.round((30 + 210 * t) / 5) } : { xp: Math.round(30 + 105 * t), caps: 5 * Math.round((60 + 260 * t) / 5) }; };   // low bets pay like a common chest, big bets like a Champion chest
const OBJ_XP = [40, 70, 100, 130, 160, 200, 240, 280, 320, 370], OBJ_YEAR = 2027, OBJ_MONTH = 0;
const OBJ_WEEKS = Array.from({ length: 10 }, () => [1, 32]).map(([a, b]) => [Date.UTC(OBJ_YEAR, OBJ_MONTH, a, 5), Date.UTC(OBJ_YEAR, OBJ_MONTH, b, 5)]);      // US Eastern (EST) midnight
const OBJ_GAMES = [
  { g: 'deathbox', name: 'Deathbox', t: [20, 40, 70, 110, 160, 220, 300, 400, 520, 700], text: n => 'Get ' + n + ' guesses right', f: e => e.correct || 0 },
  { g: 'cross', name: 'Death Cross', t: [10, 20, 35, 55, 80, 110, 150, 200, 260, 340], text: n => 'Get ' + n + ' guesses right', f: e => (e.cx && e.cx.c) || 0 },
  { g: 'golf', name: 'Golf', t: [6, 12, 24, 40, 60, 85, 120, 165, 220, 300], text: n => 'Play ' + n + ' holes', f: e => e.gh || 0 },
  { g: 'tower', name: 'Tipsy Tower', t: [5, 10, 20, 35, 55, 80, 110, 150, 200, 260], text: n => 'Pull ' + n + ' blocks', f: e => e.tp || 0 },
  { g: 'bus', name: 'Ride the Bus', t: [6, 14, 28, 45, 70, 100, 140, 190, 250, 330], text: n => 'Get ' + n + ' guesses right', f: e => e.bc || 0 },
  { g: 'bump', name: 'Speed Bump', t: [6, 14, 26, 42, 64, 92, 128, 172, 226, 300], text: n => 'Get ' + n + ' guesses right', f: e => e.bc || 0 },
  { g: 'poker', name: 'Poker', t: [2, 4, 7, 11, 16, 22, 30, 40, 52, 70], text: n => 'Win ' + n + ' hands', f: e => e.pk ? (e.pk.sw || 0) + (e.pk.mw || 0) : 0 }
];
const OBJ_LABEL = ['Warm up', 'Getting serious', 'Hard mode', 'Legend', 'Elite', 'Master', 'Champion', 'Grandmaster', 'Immortal', 'The Beast'];
const OBJ_PRIZE = [                       // what finishing all 6 tasks of a stage pays (chests go to the chest button, tokens to the Cards tab)
  [{ k: 'chest', t: 'rare', n: 1 }], [{ k: 'chest', t: 'epic', n: 1 }], [{ k: 'chest', t: 'legendary', n: 1 }], [{ k: 'chest', t: 'champion', n: 1 }],
  [{ k: 'chest', t: 'champion', n: 1 }, { k: 'chest', t: 'epic', n: 1 }],
  [{ k: 'chest', t: 'champion', n: 1 }, { k: 'chest', t: 'legendary', n: 1 }],
  [{ k: 'chest', t: 'champion', n: 2 }],
  [{ k: 'chest', t: 'champion', n: 2 }, { k: 'chest', t: 'epic', n: 1 }],
  [{ k: 'chest', t: 'champion', n: 2 }, { k: 'chest', t: 'legendary', n: 1 }],
  [{ k: 'chest', t: 'champion', n: 3 }, { k: 'chest', t: 'epic', n: 2 }]
];
const MYTH_PICKS = ['wild', 'asshole'];
function grantPrize(u, list) {
  if (!u.pq || typeof u.pq !== 'object') u.pq = {}; u.tok = u.tok || {};
  list.forEach(p => { if (p.k === 'chest') u.pq[p.t] = (u.pq[p.t] || 0) + p.n; else if (p.k === 'tok') u.tok[p.t] = (u.tok[p.t] || 0) + p.n; else if (p.k === 'myth') u.mythPick = (u.mythPick || 0) + p.n; });
}
const ET_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
function etDayStart(t = Date.now()) { const f = ET_FMT.formatToParts(new Date(t)), g = k => +((f.find(p => p.type === k) || {}).value) % 24; return t - ((g('hour') * 60 + g('minute')) * 60 + g('second')) * 1000 - (t % 1000); }
const DAILY_POOL = [
  { id: 'dbx', game: 'deathbox', text: n => 'Get ' + n + ' guesses right in Deathbox', t: 8, f: e => e.kind === 'deathbox' ? (e.correct || 0) : 0 },
  { id: 'crx', game: 'cross', text: n => 'Get ' + n + ' guesses right in Death Cross', t: 5, f: e => e.kind === 'cross' ? ((e.cx && e.cx.c) || 0) : 0 },
  { id: 'glf', game: 'golf', text: n => 'Play ' + n + ' holes of Golf', t: 4, f: e => e.kind === 'golf' ? (e.gh || 0) : 0 },
  { id: 'twr', game: 'tower', text: n => 'Pull ' + n + ' blocks in Tipsy Tower', t: 4, f: e => e.kind === 'tower' ? (e.tp || 0) : 0 },
  { id: 'bus', game: 'bus', text: n => 'Get ' + n + ' guesses right in Ride the Bus', t: 5, f: e => e.kind === 'bus' ? (e.bc || 0) : 0 },
  { id: 'bmp', game: 'bump', text: n => 'Get ' + n + ' guesses right in Speed Bump', t: 5, f: e => e.kind === 'bump' ? (e.bc || 0) : 0 },
  { id: 'pkr', game: 'poker', text: n => 'Win ' + n + ' poker hand', t: 1, f: e => e.kind === 'poker' && e.pk ? (e.pk.sw || 0) + (e.pk.mw || 0) : 0 },
  { id: 'gms', game: 'any', text: n => 'Play ' + n + ' games', t: 2, f: () => 1 }
];
function dailyPick(key) {
  let h = 2166136261; for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const rnd = () => { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0; h ^= h >>> 16; return (h >>> 0) / 4294967296; };
  const pool = DAILY_POOL.slice(), out = []; while (out.length < 3) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]); return out;
}
const DAILY_XP = 50, DAILY_GEMS = 75, DAILY_BONUS_GEMS = 250;
function dailyView(u) {
  const key = etParts().key, st = etDayStart(), log = (u.glog || []).filter(e => e.ts >= st);
  if (!u.dayDone || u.dayDone.key !== key) u.dayDone = { key, ids: {} };
  const items = dailyPick(key).map(D => { const cur = Math.min(D.t, log.reduce((a, e) => a + D.f(e), 0)); return { id: 'd:' + D.id, game: D.game, text: D.text(D.t), target: D.t, cur, claimed: !!u.dayDone.ids['d:' + D.id], xp: DAILY_XP, gems: DAILY_GEMS }; });
  return { key, items, bonus: { ready: items.every(i => i.claimed), claimed: !!u.dayDone.ids.bonus, chest: 'epic', gems: DAILY_BONUS_GEMS }, resetAt: st + 86400000 };
}
const SEASON_START = Date.UTC(2027, 0, 1, 5), SEASON_XP = 100, SEASON_GEMS = 150;
const SEASON = [
  { g: 'deathbox', name: 'Deathbox', o: [
    { text: 'Get 100 guesses right', t: 100, m: 'sum', f: e => e.correct || 0 }, { text: 'Finish 5 games', t: 5, m: 'sum', f: e => e.counted ? 1 : 0 },
    { text: 'Get 15 guesses right in one game', t: 15, m: 'max', f: e => e.correct || 0 }, { text: 'Get 10+ right in 5 different games', t: 5, m: 'sum', f: e => (e.correct || 0) >= 10 ? 1 : 0 }] },
  { g: 'cross', name: 'Death Cross', o: [
    { text: 'Get 60 guesses right', t: 60, m: 'sum', f: e => (e.cx && e.cx.c) || 0 }, { text: 'Finish 5 games', t: 5, m: 'sum', f: e => e.counted ? 1 : 0 },
    { text: 'Get 20 guesses right in one game', t: 20, m: 'max', f: e => (e.cx && e.cx.c) || 0 }, { text: 'Get 10+ right in 5 different games', t: 5, m: 'sum', f: e => ((e.cx && e.cx.c) || 0) >= 10 ? 1 : 0 }] },
  { g: 'golf', name: 'Golf', o: [
    { text: 'Play 45 holes', t: 45, m: 'sum', f: e => e.gh || 0 }, { text: 'Finish 5 games', t: 5, m: 'sum', f: e => e.counted ? 1 : 0 },
    { text: 'Shoot 42 or better over 9 holes', t: 1, m: 'sum', f: e => (e.gh || 0) >= 9 && e.gs <= 42 ? 1 : 0 }, { text: 'Play 150 holes', t: 150, m: 'sum', f: e => e.gh || 0 }] },
  { g: 'tower', name: 'Tipsy Tower', o: [
    { text: 'Pull 60 blocks', t: 60, m: 'sum', f: e => e.tp || 0 }, { text: 'Finish 5 games', t: 5, m: 'sum', f: e => e.counted ? 1 : 0 },
    { text: 'Pull 25 blocks in one game', t: 25, m: 'max', f: e => e.tp || 0 }, { text: 'Pull 200 blocks', t: 200, m: 'sum', f: e => e.tp || 0 }] },
  { g: 'bus', name: 'Ride the Bus', o: [
    { text: 'Get 60 guesses right', t: 60, m: 'sum', f: e => e.bc || 0 }, { text: 'Get off the bus 3 times', t: 3, m: 'sum', f: e => e.bw || 0 },
    { text: 'Get 15 guesses right in one game', t: 15, m: 'max', f: e => e.bc || 0 }, { text: 'Get 200 guesses right', t: 200, m: 'sum', f: e => e.bc || 0 }] },
  { g: 'kings', name: 'King\u2019s Cup', o: [
    { text: 'Pull 60 cards', t: 60, m: 'sum', f: e => e.kd || 0 }, { text: 'Finish 5 games', t: 5, m: 'sum', f: e => e.counted ? 1 : 0 },
    { text: 'Pull 3 Kings', t: 3, m: 'sum', f: e => e.kk || 0 }, { text: 'Pull 20 cards in one game', t: 20, m: 'max', f: e => e.kd || 0 }] },
  { g: 'bump', name: 'Speed Bump', o: [
    { text: 'Get 50 guesses right', t: 50, m: 'sum', f: e => e.bc || 0 }, { text: 'Cross the road 3 times', t: 3, m: 'sum', f: e => e.bw || 0 },
    { text: 'Get 8 guesses right in one game', t: 8, m: 'max', f: e => e.bc || 0 }, { text: 'Get 150 guesses right', t: 150, m: 'sum', f: e => e.bc || 0 }] },
  { g: 'poker', name: 'Poker', o: [
    { text: 'Win 10 hands', t: 10, m: 'sum', f: e => e.pk ? (e.pk.sw || 0) + (e.pk.mw || 0) : 0 }, { text: 'Finish 5 games', t: 5, m: 'sum', f: e => e.counted ? 1 : 0 },
    { text: 'Win 5 hands against other players', t: 5, m: 'sum', f: e => e.pk ? e.pk.mw || 0 : 0 }, { text: 'Play 100 hands', t: 100, m: 'sum', f: e => e.pk ? (e.pk.sh || 0) + (e.pk.mh || 0) : 0 }] }
];
function seasonView(u) {
  const done = u.objDone || {}, log = (u.glog || []).filter(e => e.ts >= SEASON_START);
  const games = SEASON.map(S => {
    const L = log.filter(e => (e.kind || 'deathbox') === S.g);
    const items = S.o.map((O, i) => { const v = O.m === 'max' ? L.reduce((a, e) => Math.max(a, O.f(e)), 0) : L.reduce((a, e) => a + O.f(e), 0), id = 's1' + S.g + i; return { id, game: S.g, text: O.text, target: O.t, cur: Math.min(O.t, v), claimed: !!done[id], xp: SEASON_XP, gems: SEASON_GEMS }; });
    return { g: S.g, name: S.name, items, done: items.filter(i => i.claimed).length, rank: !!done['s1r' + S.g] };
  });
  return { name: 'Season 1', games };
}
function objView(u) {
  const now = Date.now(), open = true, done = u.objDone || {};
  const weeks = OBJ_WEEKS.map(([a, b], w) => {
    const a0 = a;
    const items = OBJ_GAMES.map(G => { const id = 'w' + (w + 1) + G.g, target = G.t[w], cur = open ? Math.min(target, (u.glog || []).filter(e => (e.kind || 'deathbox') === G.g && e.ts >= a0 && e.ts < b).reduce((s, e) => s + G.f(e), 0)) : 0;
      return { id, game: G.g, gname: G.name, text: G.text(target), target, cur, claimed: !!done[id], xp: OBJ_XP[w] }; });
    const pr = OBJ_PRIZE[w], ch = pr.find(p => p.k === 'chest');
    return { n: w + 1, label: OBJ_LABEL[w], state: 'live', done: items.filter(i => i.cur >= i.target).length, total: OBJ_GAMES.length, items, bonus: { ready: items.every(i => i.claimed), claimed: !!done['b' + (w + 1)], chest: ch ? ch.t : 'rare', prize: pr } };
  });
  return { month: 'January', open, weeks, daily: dailyView(u), season: seasonView(u) };
}
function grant25(u) {                    // one-time, everyone who joined earlier: 2,500 gems, a rare + epic + legendary chest and one wheel spin (new accounts start with them)
  if (u.grant25) return; u.grant25 = 1; if (isCreator(u)) return;
  u.coinBonus = (u.coinBonus || 0) + 2500; if (!u.pq || typeof u.pq !== 'object') u.pq = {}; ['rare', 'epic', 'legendary'].forEach(t => { u.pq[t] = (u.pq[t] || 0) + 1; }); u.wheelBank = (u.wheelBank || 0) + 1;
  if ((u.welcomeLeft || 0) <= 0) u.chestAt = Date.now();               // a fresh 24 hour timer for the next daily chest
}
const DECK_MAX = 3;
const lineupErr = ids => { const cl = ids.map(id => Lv.rarOf(id)); if (cl.filter(c => c === 'champion').length > 1) return 'Only 1 champion card per lineup.'; if (cl.filter(c => c === 'legendary').length > 1) return 'Only 1 legendary card per lineup.'; return ''; };
function deckFill(r, u) {                // the player's saved Starting 5 are pre-entered when they sit down at a table
  if (!u || !Array.isArray(u.deck) || !u.deck.length) return; r.loadout = r.loadout || {}; if (r.loadout[u.username] && r.loadout[u.username].length) return;
  Lv.syncCards(u, realLv(u)); const ids = []; u.deck.filter(id => (u.cards || []).some(c => c.id === id && c.left > 0)).forEach(id => { if (ids.length < DECK_MAX && !lineupErr(ids.concat([id]))) ids.push(id); }); if (ids.length) r.loadout[u.username] = ids;
}
const DEAL_KINDS = [{ cls: 'legendary', lvl: 4, price: 4500 }, { cls: 'common', lvl: 6, price: 3000 }, { cls: 'rare', lvl: 5, price: 3500 }, { cls: 'epic', lvl: 5, price: 4000 }, { cls: 'uncommon', lvl: 5, price: 3200 }];
function dealsOf() {                     // three cards of the day, the same for everyone (US Eastern day): a legendary at level 4, a maxed common, a rare or epic at level 5, or an uncommon at level 5
  const key = etParts().key; let h = 2166136261; for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const rnd = () => { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0; h ^= h >>> 16; return (h >>> 0) / 4294967296; };
  const kinds = DEAL_KINDS.slice(); for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
  return kinds.slice(0, 3).map((k, slot) => { const pool = Lv.POOL(k.cls).filter(c => !c.def && !c.whole), pick = pool[Math.floor(rnd() * pool.length)];
    return { key, slot, id: pick.id, rar: k.cls, price: k.price, lvl: k.lvl, tr: Lv.tracksOfId(pick.id) }; });
}
function resetAll7(u) {                  // one-time, everyone: stats, XP and gems to zero, then the new-player start
  if (u.reset7) return; u.reset7 = 1;
  u.stats = blankStats(); u.golf = blankGolf(); u.gx = undefined; u.glog = []; u.xpBonus = 0; u.xpSeen = undefined; u.boost = null; u.boostInv = []; u.multUp = {};
  u.coinPeak = 0; u.lvCoinPeak = 0; u.coinSpent = 0; u.coinOffset = 0; u.coinBonus = 2500; u.freeG2 = 0; u.premG2 = 0; u.objDone = {}; u.streak = undefined; u.tok = {}; u.tokA = u.tokW1 = u.tokW2 = undefined; u.dealKey = undefined;
  u.pq = { rare: 1, epic: 1, legendary: 1 }; u.wheelBank = 1; u.wheelWelcome = 1; u.welcomeG = 1; u.welcomeLeft = 1; u.chestAt = 0; u.chestTier = undefined; u.bonusSpins = 0; u.grant25 = 1;
}
function henryTokens1(u) {               // one-time, creator only: 20 upgrade tokens and 100 wild tokens
  if (!isCreator(u) || u.henryTok1) return; u.henryTok1 = 1; u.tok = u.tok || {}; u.tok.auto = (u.tok.auto || 0) + 20; u.tok.wild = (u.tok.wild || 0) + 100;
}
function henryMaxCards1(u) {             // one-time, creator only: every card owned at its top level (real cards, not the unlimited toggle)
  if (!isCreator(u) || u.henryMax1) return; u.henryMax1 = 1; if (u.god) godSet(u, false); u.god = 0;
  const ids = Lv.ALL().filter(c => !c.s || c.s <= seasonNow()).map(c => c.id); u.cards = u.cards || []; u.cardLv = u.cardLv || {}; u.cardT = u.cardT || {};
  ids.forEach(id => { const n = Lv.maxLv(id) >= 7 ? 99999 : 8; let c = u.cards.find(x => x.id === id); if (!c) { c = { id, lvl: 0, uses: n, left: n }; u.cards.push(c); } c.uses = Math.max(c.uses || 0, n); c.left = Math.max(c.left || 0, n); Lv.setCardLv(u, id, Lv.maxLv(id)); });
  u.seenCards = Array.from(new Set([...(u.seenCards || []), ...ids])); u.cardsG = Lv.MAXL; u.bonusG = Array.from(new Set([...(u.bonusG || []), ...Lv.ALL().map(c => c.id)]));
}
function henryPlus1(u) {                 // one-time, creator only: the Premium+ pass
  if (!isCreator(u) || u.henryPlus1) return; u.henryPlus1 = 1; u.premium = true; u.plusCard = 1;
}
function tokSync(u) {                    // pass tokens: a free card upgrade at level 74, and 5 wild uses at levels 23 and 52
  const L = realLv(u); u.tok = u.tok || {};
  if (L >= 74 && !u.tokA) { u.tokA = 1; u.tok.auto = (u.tok.auto || 0) + 1; }
  if (L >= 23 && !u.tokW1) { u.tokW1 = 1; u.tok.wild = (u.tok.wild || 0) + 5; }
  if (L >= 52 && !u.tokW2) { u.tokW2 = 1; u.tok.wild = (u.tok.wild || 0) + 5; }
}
function passSync(u) {                    // pays the chests and unlocks for every level reached (free track for all, premium track for premium accounts)
  const L = realLv(u); if (!u.pq || typeof u.pq !== 'object') u.pq = {}; const add = t => { u.pq[t] = (u.pq[t] || 0) + 1; };
  for (let i = (u.freeG2 || 0) + 1; i <= L; i++) { if (i <= 75 && (i % 10 === 0 || i === 75)) add(freeChestAt(i) || wpick({ common: 60, rare: 37, epic: 3 })); if (i === 70) unlimCard(u, 'snipe'); u.freeG2 = i; }
  if (!hasPremium(u)) return; if (!Array.isArray(u.cosOwn)) u.cosOwn = []; /* premium: the player picks one level 7 card (/premium/pick); older accounts keep the Asshole they already got */
  for (let i = (u.premG2 || 0) + 1; i <= L; i++) { const t = premChestAt(i); if (t) add(t); Object.keys(GAME_LOCK).forEach(g => { if (GAME_LOCK[g] === i) { if (!Array.isArray(u.games)) u.games = []; if (!u.games.includes(g)) u.games.push(g); } }); u.premG2 = i; }
}
const levelGem = i => { const f = i % 5 === 0; return i > 750 ? 0 : i > 75 ? 300 + 100 * Math.ceil((i - 75) / 75) : i <= 15 ? (f ? 75 : 25) : i <= 30 ? (f ? 150 : 50) : i <= 50 ? (f ? 300 : 75) : (f ? 500 : 125); };      // gems paid for reaching level i (from level 2)
function levelCoins(u) { let t = 0; const L = realLv(u); const m = hasPremium(u) ? 2 : 1; for (let i = 2; i <= Math.min(L, 750); i++) t += levelGem(i) * (i > 75 ? 1 : m); if (hasPremium(u) && L >= 75) t += 2000; if (hasPremium(u)) t += 500; return t; }          // every level pays 25 gems, every 5th pays 100
function coinsOf(u) { u.coinPeak = Math.max(u.coinPeak || 0, playCoins(u)); u.lvCoinPeak = Math.max(u.lvCoinPeak || 0, levelCoins(u)); return Math.max(0, u.coinPeak + u.lvCoinPeak + (u.coinBonus || 0) - (u.coinSpent || 0) + (u.coinOffset || 0)); }
const tokenAts = Array.from({ length: 15 }, (_, k) => 4 + 5 * k), lvMult = L => L < 4 ? 1 : Math.round((1.15 + Math.min(14, Math.floor((L + 1) / 5) - 1) * (5 - 1.15) / 14) * 100) / 100;     // levels 4, 9, 14 ... 99: 1.15x rising evenly to 5x
const BOOST_FAR = Date.UTC(2099, 0, 1);
function permSync(u) {                   // multipliers are permanent: the best one you own is always on, and a better one takes over from a weaker one
  let best = (u.boost && u.boost.mult) || 1; (u.boostInv || []).forEach(m => { if (m > best) best = m; }); if (u.boostInv && u.boostInv.length) u.boostInv = [];
  if (best > 1 && (!u.boost || u.boost.mult !== best || u.boost.until !== BOOST_FAR)) u.boost = { mult: best, until: BOOST_FAR };
}
function syncBoost(u) {                  // while a booster is active, XP earned from playing is multiplied (the extra goes into xpBonus)
  permSync(u); const b = baseXp(u), now = Date.now(); let changed = false;
  if (u.xpSeen === undefined) { u.xpSeen = b; u.xpSeenAt = now; return; }
  const d = b - u.xpSeen;
  const rm = u.room && DB.rooms[u.room], tk = rm && rm.game && rm.tokenOn && rm.tokenOn[u.username] || 1, pm = tk * (u.boost && u.xpSeenAt < u.boost.until ? u.boost.mult : 1);
  if (d > 0 && pm > 1) { u.xpBonus = (u.xpBonus || 0) + Math.round(d * (pm - 1)); changed = true; }
  u.xpSeen = b; u.xpSeenAt = now; if (u.boost && now >= u.boost.until) { u.boost = null; changed = true; }
  if (changed) save();
}
function addBoost(u, mult) { syncBoost(u); if (!u.boost || mult > u.boost.mult) u.boost = { mult, until: BOOST_FAR }; }         // permanent; a weaker one is simply absorbed
const boostView = u => { permSync(u); return u.boost && u.boost.until > Date.now() ? { mult: u.boost.mult, until: u.boost.until, perm: true } : null; };
/* coin shop */
const CHEST_PRICE = 120, bulkDisc = n => n >= 50 ? .10 : n >= 30 ? .08 : n >= 15 ? .065 : 0, bulkCost = n => Math.round(CHEST_PRICE * n * (1 - bulkDisc(n)));
const SHOP = [
  { id: 'boost2', name: '2x XP booster', desc: 'Permanent. Doubles the XP you earn.', cost: 8000 },
  { id: 'boost3', name: '3x XP booster', desc: 'Permanent. Triples the XP you earn.', cost: 50000 }
];

const SPIN_COINS = 25;                                                              // every spin also pays this automatically
function pickDef(list, taken) { const left = list.filter(c => !taken.includes(c.id)); const a = left.length ? left : list; return a[Math.floor(Math.random() * a.length)]; }
function grantItems(u, type, mult) {       // returns a list of items; mult comes from Double tiles (each hit doubles again)
  const real = realLv(u), taken = [];
  if (type.startsWith('xp')) { const xp = +type.slice(2) * mult; u.xpBonus = (u.xpBonus || 0) + xp; return [{ type: 'xp', xp }]; }
  if (type.startsWith('coin')) { const coins = +type.slice(4) * mult; u.coinBonus = (u.coinBonus || 0) + coins; return [{ type: 'coin', coins }]; }
  if (type.startsWith('boost')) { const m = +type.slice(5), hours = 0; addBoost(u, m); return [{ type: 'boost', mult: m, hours }]; }
  if (type === 'levelup') {
    let gained = 0, extra = 0, L = 0;
    for (let i = 0; i < mult; i++) { const xp = Lv.xpOf(u, gst, gxs); L = Lv.levelOf(xp); if (L >= Lv.MAXL) { extra += 1000; u.xpBonus = (u.xpBonus || 0) + 1000; } else { u.xpBonus = (u.xpBonus || 0) + (Lv.xpFor(L + 1) - xp); gained++; } }
    const out = []; if (gained) out.push({ type: 'levelup', level: Lv.levelOf(Lv.xpOf(u, gst, gxs)), count: gained }); if (extra) out.push({ type: 'xp', xp: extra }); return out;
  }
  const out = [];
  for (let i = 0; i < Math.min(mult, 12); i++) {                        // every Double hit doubles the number of cards too (up to 12)
    if (type === 'common') { const d = pickDef(Lv.POOL('common'), taken), n = Lv.startUses(d.id); taken.push(d.id); Lv.grantCard(u, d.id, n); out.push({ type, card: d.id, uses: n }); }
    else if (type === 'uncommon' || type === 'rare' || type === 'epic') { const d = pickDef(Lv.POOL(type), taken), n = Lv.startUses(d.id); taken.push(d.id); Lv.grantCard(u, d.id, n); out.push({ type, card: d.id, uses: n }); }
    else { const d = pickDef(Lv.POOL('legendary'), taken), n = Lv.startUses(d.id); taken.push(d.id); Lv.grantCard(u, d.id, n); out.push({ type: 'legendary', card: d.id, uses: n }); }
  }
  return out;
}
/* ---- daily chests (replace the wheel): every chest always has caps + XP, and may have a booster and a card ---- */
const CHEST_TIERS = [       // every part is rolled on its own, so a chest can be just caps, just XP, any mix, and hold several cards
  { id: 'common',    p: 50, caps: [25, 50],   xp: [10, 20],  boostP: 0, boost: [1.25, 1.5],       cards: { common: 70, uncommon: 16, rare: 13.5, epic: .5 } },
  { id: 'rare',      p: 30, caps: [45, 80],  xp: [40, 85], boostP: 0, boost: [1.25, 1.75], cards: { common: 46, uncommon: 24, rare: 22, epic: 7, legendary: 1 } },
  { id: 'epic',      p: 15, caps: [70, 115],  xp: [65, 135], boostP: 0, boost: [1.5, 2],      cards: { common: 24, uncommon: 24, rare: 32, epic: 16, legendary: 3.7, champion: .3 } },
  { id: 'legendary', p: 5,  caps: [110, 150],  xp: [100, 200],   boostP: 0, boost: [1.75, 2.5],       cards: { common: 10, uncommon: 16, rare: 32, epic: 30, legendary: 11, champion: 1 } },
  { id: 'champion',  p: 0,  caps: [220, 320],  xp: [150, 275],  boostP: 0, boost: [2, 3],             cards: { rare: 14, epic: 38, legendary: 40, champion: 8 } },   // shop only, never rolled for free chests
  { id: 'mega',      p: 0,  caps: [2500, 4000], xp: [230, 350], boostP: .3, boost: [2, 2.5],  cards: { epic: 26, legendary: 52, champion: 22 } }   // shop only: 5x the Champion Chest
];
const rint = (a, b, step) => a + step * Math.floor(Math.random() * ((b - a) / step + 1));
function wpick(o) { const t = Object.values(o).reduce((a, b) => a + b, 0); let r = Math.random() * t; for (const k in o) { if ((r -= o[k]) < 0) return k; } return Object.keys(o)[0]; }
function chestTierOf(u) { if (!u.chestTier) u.chestTier = wpick(Object.fromEntries(CHEST_TIERS.map(t => [t.id, t.p]))); return u.chestTier; }
function unlimCard(u, id) {             // a level 7 card that never runs out
  if (!Array.isArray(u.cards)) u.cards = []; if (!Array.isArray(u.seenCards)) u.seenCards = []; if (!u.cardLv) u.cardLv = {};
  let e = u.cards.find(c => c.id === id); if (!e) { e = { id, lvl: 0, uses: 0, left: 0 }; u.cards.push(e); }
  e.left = e.uses = 99999; Lv.setCardLv(u, id, 7); if (!u.seenCards.includes(id)) u.seenCards.push(id);
}
function chestCard(u, type) {
  const out = chestCard0(u, type);
  if ((type === 'epic' || type === 'legendary') && Math.random() < .003) { const c = out[0]; if (c && Lv.maxLv(c.card) === 7 && Lv.rarOf(c.card) !== 'champion') { unlimCard(u, c.card); c.uses = 99999; } }      // extremely rare: the card comes unlimited
  return out;
}
function chestCard0(u, type) {
  if (type === 'champion') { const id = pickDef(Lv.POOL(type), []).id, n = Lv.startUses(id); Lv.grantCard(u, id, n); return [{ type, card: id, uses: n }]; }
  return grantItems(u, type, 1);
}
function timedChestOpen(u) {            // 75% common box (a little of everything), 15% pure gem bag, 10% pure XP box; never a mix of the pure ones
  syncBoost(u); const k = wpick({ box: 75, gems: 15, xp: 10 });
  if (k === 'gems') { const caps = rint(200, 600, 5); u.coinBonus = (u.coinBonus || 0) + caps; return { tier: 'legendary', pure: 'gems', caps, xp: 0, boost: null, cards: [] }; }
  if (k === 'xp') { const xp = rint(120, 360, 5); u.xpBonus = (u.xpBonus || 0) + xp; return { tier: 'epic', pure: 'xp', caps: 0, xp, boost: null, cards: [] }; }
  const r = chestRoll(u, CHEST_TIERS.find(t => t.id === 'common'), 0); return r;
}
function chestOpen(u, timed) { if (timed) return timedChestOpen(u); syncBoost(u); const r = chestRoll(u, CHEST_TIERS.find(t => t.id === chestTierOf(u)), 0); u.chestTier = null; return r; }
function chestRoll(u, T, minCards) {
  const caps = rint(T.caps[0], T.caps[1], 5), xp = rint(T.xp[0], T.xp[1], 5); let boost = null, cards = [];
  if (Math.random() < T.boostP) boost = +(T.boost[0] + .25 * Math.floor(Math.random() * ((T.boost[1] - T.boost[0]) / .25 + 1))).toFixed(2);
  if (!CARDS_OFF && (minCards || Math.random() < .6)) { const n = Math.max(minCards || 0, +wpick({ 1: 75, 2: 20, 3: 5 })); for (let k = 0; k < n; k++) cards = cards.concat(chestCard(u, wpick(T.cards))); }   // 60% of chests hold cards; tier decides the rarity odds
  if (caps) u.coinBonus = (u.coinBonus || 0) + caps; if (xp) u.xpBonus = (u.xpBonus || 0) + xp;
  if (boost) addMult(u, boost);
  return { tier: T.id, caps, xp, boost, cards };
}
const SCHEST = {      // pick your tier: each always holds gems, XP and at least one card (champion at least two); prices climb with rarity
  rare: { cost: 250, name: 'Rare Chest', desc: 'Bottlecaps and XP', min: 0 },
  epic: { cost: 500, name: 'Epic Chest', desc: 'More bottlecaps and XP, and boosters', min: 0 },
  legendary: { cost: 1000, name: 'Legendary Chest', desc: 'Big bottlecap and XP rewards', min: 0 },
  champion: { cost: 2500, name: 'Champion Chest', desc: 'The best regular chest: huge bottlecaps and XP', min: 0 },
  mega: { cost: 12500, name: 'Mega Champion Chest', desc: '5x the Champion Chest: giant bottlecap and XP rewards', min: 0 }
};
function shopChestOpen(u, kind) { syncBoost(u); return chestRoll(u, CHEST_TIERS.find(t => t.id === kind), SCHEST[kind].min); }
const CARD_COOLDOWN = 4 * 3600e3, CARD_GAME_MAX = 2, BEER_SEC = 60;      // the same card once per 4 hours; two cards per player per game; 60 seconds of drinking = 1 beer
function cardInfoOf(u, id) {
  const lvl = Lv.lvOfCard(u, id), own = (u.cards || []).find(c => c.id === id), left = own ? own.left : 0, T = Lv.levelsOf(u, id), ks = Lv.tracksOfId(id), cu = Lv.canUp(id), all6 = ks.every(k => T[k] >= 6);
  const tracks = ks.map(k => ({ k, name: Lv.TRK_NAME[k], lvl: T[k], cur: Lv.valOf(id, k, T[k]), next: cu && T[k] < 6 ? Lv.valOf(id, k, T[k] + 1) : null, cost: cu ? Lv.trkCost(id, k, T[k]) : null }));
  return { lvl, max: Lv.maxLv(id), unl: lvl >= 7, canUp: cu, tracks, top: cu && all6 ? Lv.topCost(id, lvl) : null, buy: left < 1 ? Lv.buyCost(id, lvl) : null, sec: Lv.secOf(id, T.D || 0) || Lv.kickOf(T.D || 0), targets: ks.includes('P') ? Lv.targetsOf(id, T.P) : 1, cool: Lv.coolFor(id, T), skip: Lv.tracksOfId(id).includes('S') ? Lv.skipOf(id, T.S) : ((Lv.defOf(id) || {}).skip || 0), left, startUses: Lv.startUses(id), last: (u.cardLast || {})[id] || 0 };
}
const cardStatsOf = u => u.cardStats || (u.cardStats = { played: 0, recv: 0, estSec: 0, actSec: 0, trk: 0, estTrk: 0, per: {} });
function cardStatsView(u) { const s = cardStatsOf(u); return { played: s.played, recv: s.recv, estSec: s.estSec, actSec: s.actSec, trk: s.trk, estTrk: s.estTrk, per: s.per }; }
function cardsClean(u) { if (u.cards) u.cards = u.cards.filter(c => Lv.defOf(c.id)); if (u.seenCards) u.seenCards = u.seenCards.filter(id => Lv.defOf(id)); if (Array.isArray(u.deck)) u.deck = u.deck.filter(id => Lv.defOf(id)).slice(0, 3); }
function cardsV2(u) {                    // one-time: the old four-track upgrades become one overall level (everyone restarts at level 0)
  if (u.cardsV2) return; u.cardsV2 = 1; u.cardLv = {}; u.cardLast = {}; u.cardUp = {};
}
function logBeerAmt(me, amt) {            // put drinking from a card into the beer counter, the same way a hand-logged beer goes in (1 beer at a time)
  const r2 = v => Math.round(v * 100) / 100; let left = r2(amt);
  while (left >= 0.01) {
    const a = Math.min(1, left); left = r2(left - a);
    const tg = manualTarget(me), e = tg ? entry(me, tg.r) : null; me.stats.beers = Math.min(100000, r2((+me.stats.beers || 0) + a));
    if (e) bumpManual(me, e, a, tg.r); else { const gp = gpOf(me); if (gp) gp.beers = r2((gp.beers || 0) + a); }
    if (!Array.isArray(me.beerLog)) me.beerLog = []; if (!Array.isArray(me.beerLogG)) me.beerLogG = [];
    me.beerLog.push(a); me.beerLogG.push(e ? e.id : null); if (me.beerLog.length > 30) { me.beerLog.shift(); me.beerLogG.shift(); }
  }
}
function finishPending(r, c) {              // everyone has closed (or defended): clear it, and send back any reversed card to the player who played it
  r.cardPending = null;
  if ((!c.bounce || !c.bounce.length) && c.extra > 0 && c.defended && c.defended.length) { const by1 = c.defended[c.defended.length - 1]; r.cardSeq = (r.cardSeq || 0) + 1; r.cardEv = { seq: r.cardSeq, by: by1, id: c.id, lvl: 0, sec: c.extra, target: c.by, targets: [c.by], line: '@' + by1 + '’s block backfires! @' + c.by + ' drinks ' + c.extra + ' seconds.' }; r.cardPending = { seq: r.cardSeq, by: by1, id: c.id, sec: c.extra, targets: [c.by], closed: [], t: Date.now(), noDefend: true }; return; }
  if (!c.bounce || !c.bounce.length) return;
  const by = c.bounce[c.bounce.length - 1], sec = (c.sec || 0) * c.bounce.length + (c.extra || 0); r.cardSeq = (r.cardSeq || 0) + 1;
  r.cardEv = { seq: r.cardSeq, by, id: c.id, lvl: 0, sec, target: c.by, targets: [c.by], line: '@' + by + ' reversed it! @' + c.by + ' takes it back' + (sec ? ': ' + sec + ' seconds.' : '.') };
  r.cardPending = { seq: r.cardSeq, by, id: c.id, sec, targets: [c.by], closed: [], t: Date.now(), whole: !!c.whole, noDefend: true };
}
function pruneCard(r) {                    // drop people who left the room from a running card, and clear it when nobody is left or it got stuck
  const c = r.cardPending; if (!c) return;
  c.targets = c.targets.filter(n => r.players.some(p => p.name === n)); if (!c.targets.length || Date.now() - c.t > 10 * 60e3) r.cardPending = null; else if (c.closed.length >= c.targets.length) finishPending(r, c);
}
function resetTestCards(u) {            // one-time clean slate: removes the test cards the creator was given earlier
  if (!u || u.testCards !== 4) return; u.testCards = 5; u.cards = []; u.seenCards = []; u.minorG = []; u.bonusG = []; u.cardUp = {};
}

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UP_URL = process.env.UPSTASH_REDIS_REST_URL, UP_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, ''), SB_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const REMOTE = !!((SB_URL && SB_KEY) || UP_URL), STORE = SB_URL && SB_KEY ? 'supabase' : UP_URL ? 'upstash' : 'file';
const NAME_RE = /^[a-z0-9_]{3,16}$/, CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_SEATS = 4;
const seatsMax = r => r.kind === 'bump' ? 1 : r.kind === 'kings' ? 8 : r.kind === 'tower' ? 6 : r.kind === 'bus' ? 1 : r.kind === 'deathbox' || r.kind === 'cross' || !r.kind ? 6 : MAX_SEATS;      // Ride the Bus is a solo game

let DB = { users: {}, tokens: {}, rooms: {} };
const lastBeer = {};
const fails = {};                       // login throttling (in memory)
const key = n => String(n || '').toLowerCase();
const uid = () => crypto.randomBytes(5).toString('hex');
const user = n => DB.users[key(n)] || null;

/* ---------- persistence ---------- */
async function upstash(cmd) {
  const r = await fetch(UP_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + UP_TOKEN }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('upstash ' + r.status + ' ' + (j.error || ''));
  return j.result;
}
/* Supabase: one table, bargo_kv(key text primary key, value text). Uses the REST API with the server-only service key. */
const sbHead = () => SB_KEY.startsWith('sb_') ? { apikey: SB_KEY, 'Content-Type': 'application/json' } : { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json' };   // new sb_secret_ keys aren't JWTs, so no Bearer header
async function kvGet(k) {
  if (STORE === 'supabase') {
    const r = await fetch(SB_URL + '/rest/v1/bargo_kv?select=value&key=eq.' + encodeURIComponent(k), { headers: sbHead() });
    if (!r.ok) throw new Error('supabase ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 160));
    const j = await r.json(); return j.length ? j[0].value : null;
  }
  return upstash(['GET', k]);
}
async function kvSet(k, v) {
  if (STORE === 'supabase') {
    const r = await fetch(SB_URL + '/rest/v1/bargo_kv?on_conflict=key', { method: 'POST', headers: Object.assign(sbHead(), { Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify([{ key: k, value: v }]) });
    if (!r.ok) throw new Error('supabase ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 160));
    return;
  }
  return upstash(['SET', k, v]);
}
async function load() {
  let raw = null;
  if (REMOTE) {
    // Never start empty when the database is configured: a failed read followed by a save would wipe every account.
    let err = null;
    for (let i = 0; i < 6; i++) { try { raw = await kvGet('bargo:data'); err = null; break; } catch (e) { err = e; await new Promise(r => setTimeout(r, 1000 * (i + 1))); } }
    if (err) { console.error('FATAL: could not read the ' + STORE + ' database, refusing to start empty:', err.message); process.exit(1); }
  } else {
    try { const f = path.join(DATA_DIR, 'bargo-data.json'); if (fs.existsSync(f)) raw = fs.readFileSync(f, 'utf8'); } catch (e) { console.error('file read failed:', e.message); }
    if (process.env.RENDER) console.warn('WARNING: no database configured — accounts and stats are lost on every redeploy. Set SUPABASE_URL and SUPABASE_SERVICE_KEY (see README).');
  }
  if (raw) {
    const d = JSON.parse(raw); DB = Object.assign({ users: {}, tokens: {}, rooms: {} }, d);
    if (REMOTE && Object.keys(DB.users).length) { try { await kvSet('bargo:backup', raw); } catch (e) { console.error('backup failed:', e.message); } }   // copy of the data as it was at boot
  }
  console.log('loaded', Object.keys(DB.users).length, 'users,', Object.keys(DB.rooms).length, 'rooms', '(' + STORE + ')');
}
let saveTimer = null, saving = false, dirty = false;
function save() { dirty = true; if (saveTimer) return; saveTimer = setTimeout(flush, 600); }
async function flush() {
  saveTimer = null; if (saving) { save(); return; } if (!dirty) return; dirty = false; saving = true;
  const raw = JSON.stringify(DB);
  try {
    if (REMOTE) await kvSet('bargo:data', raw);
    else { fs.mkdirSync(DATA_DIR, { recursive: true }); const f = path.join(DATA_DIR, 'bargo-data.json'); fs.writeFileSync(f + '.tmp', raw); fs.renameSync(f + '.tmp', f); }
  } catch (e) { console.error('save failed:', e.message); dirty = true; }
  saving = false;
}
process.on('SIGTERM', async () => { await flush(); process.exit(0); });

/* ---------- helpers ---------- */
const blankGolf = () => ({ par: 0, holes: 0, sum: 0, low: null, high: null, count: 0, beers: 0, games: 0 });
const gst = u => u.golf || (u.golf = blankGolf());
/* extra per-game stats for Tipsy Tower, Ride the Bus and Poker (estimate = counts done normalised to the 0.75 s pace, beers = manual log) */
const gxs = u => { const x = u.gx || (u.gx = {});
  const def = () => ({ tower: { count: 0, beers: 0, pulls: 0, falls: 0 }, bus: { count: 0, beers: 0, won: 0 }, bump: { count: 0, beers: 0, won: 0, h: 0, c: 0, lost: 0, best: 0 }, poker: { count: 0, beers: 0, solo: { h: 0, w: 0 }, multi: { h: 0, w: 0 } }, cross: { count: 0, beers: 0, h: 0, c: 0 } });
  const fill = (o, d) => { for (const k of Object.keys(d)) { if (o[k] === undefined) o[k] = d[k]; else if (d[k] && typeof d[k] === 'object') fill(o[k], d[k]); } };
  fill(x, def()); return x; };
const realUser = (r, name) => { const st = r.players.find(s => s.name === name); return (st && !st.test) ? user(name) : null; };
const keepStats = (r, kind) => (kind !== 'tower' && kind !== 'cross') || (r.game && r.game.players.length >= 2);   // only Ride the Bus and Poker save stats when played alone
const gxCount = (r, name, kind, n, countSec) => { if (kind === 'tower' || kind === 'kings') return; if (r.opts && r.opts.noDrink) return; const u = realUser(r, name); if (!u || !keepStats(r, kind)) return; const c = (+n || 0) * countSec / 0.75; gxs(u)[kind].count += c; entry(u, r).gxc += c; };
const blankStats = () => ({ games: 0, gamesFrac: 0, correct: 0, wrong: 0, count: 0, longest: 0, hintGuesses: 0, beers: 0 });   // beers = beers the player says they actually drank
// What other people may see of an account. Private accounts never show stats (and never appear in search).
const isCreator = u => key(u.username) === 'henry';
const realLv = u => Lv.levelOf(Lv.xpOf(u, gst, gxs));
const shownLv = u => (Lv.xpOf(u, gst, gxs) > 0 ? realLv(u) : 0);   // 0 = hasn't earned anything yet (black ring)   // only the creator can pin a different level; null = earned
let _br = { t: 0, m: {} };      // top three by total XP across every account (cached a few seconds)
function beerRank(u) {
  if (Date.now() - _br.t > 4000) { const m = {}; Object.values(DB.users).map(x => ({ x, xp: Lv.xpOf(x, gst, gxs) })).filter(r => r.xp > 0).sort((a, b) => (b.xp - a.xp) || ((a.x.created || 0) - (b.x.created || 0))).forEach((r, i) => { m[key(r.x.username)] = i + 1; }); _br = { t: Date.now(), m }; }
  return _br.m[key(u.username)] || null;
}
const cosm = u => ({ nc: itemSel(u).name, ai: itemSel(u).ava, cb: null, cl: null, pm: hasPremium(u), creator: isCreator(u), god: isCreator(u) && !!u.god, badgePick: null, br: beerRank(u), tag: (!isCreator(u) && u.tag) ? String(u.tag) : null, ctext: isCreator(u) && u.creatorText ? String(u.creatorText) : null, pv: u.photo ? (u.photoV || 1) : 0, lv: shownLv(u) });
const r9of = u => { const L = (u.glog || []).filter(e => e.kind === 'golf' && e.counted && e.gh === 9); return { n: L.length, low: L.length ? Math.min(...L.map(e => e.gs)) : null, avg: L.length ? L.reduce((a, e) => a + e.gs, 0) / L.length : null }; };
const cardsPub = u => (u.cards || []).filter(c => c.left > 0).map(c => ({ id: c.id, left: c.left, uses: c.uses }));
const pub = (u, viewer) => (u.private && u !== viewer)
  ? Object.assign({ username: u.username, avaColor: u.avaColor || null, private: true, stats: null }, cosm(u))
  : Object.assign({ username: u.username, avaColor: u.avaColor || null, private: !!u.private, stats: u.stats, golf: u.golf || blankGolf(), gx: gxs(u), r9: r9of(u), cards: cardsPub(u), deck: (Array.isArray(u.deck) ? u.deck : []).filter(id => (u.cards || []).some(c => c.id === id)), seen: u.seenCards || [] }, cosm(u));
function meView(u) {
  const m = meView0(u); if (CARDS_OFF && m && m.cardAll) { Object.assign(m, { deals: [], deck: [], tok: { auto: 0, wild: 0 }, p7pick: false, mythPick: null, cards: [], cardCatalog: [], cardAll: [], seen: [], cardLv: {}, cardLast: {}, cardInfo: {}, cardStats: {}, cardBonus: [], shop: [], sellPer: {} }); m.items = itemsView(u); m.itemSel = itemSel(u); m.emotes = emotesView(u); m.emoSel = emoSelOf(u); m.xpwLeft = Math.max(0, XPW_DAILY - (u.xpwDay === etParts().key ? (u.xpwN || 0) : 0)); m.xpwMax = XPW_MAX; m.nc = itemSel(u).name; m.sdaily = shopDaily(u); m.avaColor = u.avaColor || null; }
  return m;
}
function meView0(u) {
  seasonRoll(u); resetCreatorRewards(u); welcomeToThree(u); resetCreatorXpCaps(u); wipeCreatorCards(u); restoreCreatorLevelCards(u); wipeCreatorXp(u); if (!u.capsZero) { u.capsZero = 1; u.coinOffset = 0; u.coinOffset = -coinsOf(u); } freshStart(u); syncSpins(u); freshStart3(u); lvPay(u); launchGrant(u); redoCreatorChests(u); redoCreatorChests2(u); resetCreatorNow(u); creatorGems1000(u); trimCreatorCards(u); refundJoe(u); freshCreator5(u); freshCreator6(u); rankGemReset(u); henryPlus1(u); bottleReset1(u); grant25(u); resetAll7(u); passSync(u); syncBoost(u); tokSync(u);
  const list = a => a.map(user).filter(Boolean).map(x => pub(x, u));
  resetTestCards(u); cardsV2(u); cardsClean(u); const xp0 = Lv.xpOf(u, gst, gxs), real = Lv.levelOf(xp0), cards = Lv.syncCards(u, real), L0 = shownLv(u), L = L0 || 1, xp = L === real ? xp0 : Lv.xpFor(L);
  return { deals: (() => { const got = u.dealDay === etParts().key ? (u.dealGot || []) : []; return dealsOf().map(d => ({ ...d, bought: got.includes(d.slot) })); })(), deck: Array.isArray(u.deck) ? u.deck : [], tok: (tokSync(u), { auto: (u.tok || {}).auto || 0, wild: (u.tok || {}).wild || 0 }), p7pick: hasPremium(u) && !u.p7 && !u.ass7, obj: objView(u), mythPick: u.mythPick ? MYTH_PICKS : null, orders: isCreator(u) ? (DB.orders || []).filter(o => o.status === 'pending').length : 0, packs: PACKS, games: gamesOwned(u), gameLock: GAME_LOCK, gamePrice: GAME_PRICE, gameAll: GAME_ALL, prices: { prem: PREM_PRICE, plus: PLUS_PRICE }, plus: !!u.plusCard, skipCost: realLv(u) < 75 ? skipCost(realLv(u) + 1) : 0, pq: u.pq || {}, passMajor: Lv.PASS.major, passMinor: Lv.PASS.minor, premChests: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [5 * (i + 1), premChestAt(5 * (i + 1))])), prem: hasPremium(u), cosOwn: cosOwned(u), cosB: cosShown(u, 'b'), cosL: cosShown(u, 'l'), premCos: PREM_COS, streak: streakView(u), wheel: wheelView(u), god: isCreator(u) && !!u.god, tokens: tokenAts.map(at => ({ at, m: lvMult(at), own: real >= at && hasPremium(u) })), level: { xp, xpReal: xp0, L, real, zero: L0 === 0, forced: L !== real, cur: Lv.xpFor(L), next: L >= Lv.MAXL ? null : Lv.xpFor(L + 1) }, cards: cards.map(c => ({ ...c })), cardCatalog: Lv.CATALOG, season: { n: seasonNow(), endsAt: seasonNow() === 1 ? SEASON2_AT : 0 }, cardBonus: Lv.bonusFor(seasonNow()), cardAll: Lv.ALL().filter(c => !c.s || c.s <= seasonNow()).map(c => { const tr = Lv.tracksOfId(c.id); return ({ ...c, tr, tv: Object.fromEntries(tr.map(k => [k, [0, 1, 2, 3, 4, 5, 6].map(l => Lv.valOf(c.id, k, l))])), rar: Lv.rarOf(c.id), kind: Lv.PASS.major.includes(c.id) ? 'major' : Lv.PASS.minor.includes(c.id) ? 'minor' : 'special', at: Lv.PASS.major.includes(c.id) ? 5 * (Lv.PASS.major.indexOf(c.id) + 1) : Lv.PASS.minor.includes(c.id) ? 3 + 5 * Lv.PASS.minor.indexOf(c.id) : 0 }); }), seen: u.seenCards || [], chest: spinView(u), xpBonus: u.xpBonus || 0, coins: coinsOf(u), shop: SHOP, boostInv: u.boostInv || [], mults: multsView(u), multSell: Object.fromEntries(MULT_TIERS.map(m => [m, Math.round(usePrice(m) * .25)])), bulkTiers: [[15, 6.5], [30, 8], [50, 10]], chestPrice: CHEST_PRICE, sellPer: SELL, schest: Object.entries(SCHEST).map(([id, g]) => ({ id, ...g })), boost: boostView(u), cardLv: u.cardLv || {}, cardLast: u.cardLast || {}, cardInfo: Object.fromEntries((u.seenCards || []).map(id => [id, cardInfoOf(u, id)])), cardStats: cardStatsView(u), username: u.username, avaColor: u.avaColor || null, private: !!u.private, dryDefault: !!u.dryDefault, stats: u.stats, golf: gst(u), gx: gxs(u), towerSets: u.towerSets || [], ...cosm(u),
    ...(isCreator(u) ? { tagged: Object.values(DB.users).filter(x => x.tag).map(x => ({ username: x.username, tag: x.tag })) } : {}), glog: (u.glog || []).map(e => ({ mb: e.mb || 0, kind: e.kind || 'deathbox', gh: e.gh || 0, gs: e.gs || 0, gl: e.gl === undefined ? null : e.gl, gx: e.gx === undefined ? null : e.gx, id: e.id, ts: e.ts, players: e.players, correct: e.correct, wrong: e.wrong, count: e.count, beers: e.beers, longest: e.longest, frac: e.frac, counted: e.counted, tp: e.tp || 0, tf: e.tf || 0, bw: e.bw || 0, bc: e.bc || 0, kd: e.kd || 0, kk: e.kk || 0, ph: e.ph || 0, pl: e.pl || 0, pcards: e.pcards || 0, gxc: e.gxc || 0, pk: e.pk || null, cx: e.cx || null })), friends: list(u.friends), room: u.room && DB.rooms[u.room] ? u.room : null };
}
function hashPass(pass, salt) { return crypto.scryptSync(pass, salt, 32).toString('hex'); }
function newToken(u) { const t = crypto.randomBytes(24).toString('hex'); DB.tokens[t] = u.username; return t; }
const drop = (arr, n) => arr.filter(x => key(x) !== key(n));
const has = (arr, n) => arr.some(x => key(x) === key(n));

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}
const fail = (res, code, msg) => send(res, code, { error: msg });
function readBody(req) {
  return new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > 100000) { no(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(e); } }); });
}

/* ---------- rooms ---------- */
function genCode() { for (;;) { const c = String(crypto.randomInt(10000)).padStart(4, '0'); if (!DB.rooms[c]) return c; } }       // room codes are 4 digits, so a number pad is all you need
function autoDrink(r) {              // "drinking off": nobody counts, so every penalty resolves itself and the game just keeps moving
  const g = r.game; if (!g || g.over) return; const a = g.players && g.players[g.turn];
  try {
    if (g.kind === 'golf') { if (g.phase === 'results') g.players.forEach(p => { g.done[p.name] = true; }); }
    else if (g.kind === 'bus') { if (g.pending && a) Bus.countDone(g, a.name); }
    else if (g.kind === 'bump') { if (g.pending && a) Bump.countDone(g, a.name); }
    else if (g.kind === 'cross') { if (g.phase === 'count' && g.pending && a) Cross.countDone(g, a.name); }
    else if (g.kind === 'kings') { if (g.phase === 'count' || g.phase === 'rule' || g.phase === 'pick') Kings.allDone(g); }
    else if (g.kind === 'poker') { if (g.phase === 'settle') { g.pending = []; g.phase = 'done'; } }
    else if (g.kind === 'tower') { /* the Tower engine handles it */ }
    else if (g.phase === 'count' && g.pending) { const ev = Engine.resolveCount(g); if (ev && (ev.kind === 'shrink' || ev.kind === 'over')) evOf(g, ev, a ? a.name : ''); }
  } catch (e) { console.error('autoDrink', e); }
}
const BOTT = new Set();
function botNeeded(r) {
  const g = r.game; if (!g || g.over || !r.players.some(p => p.bot)) return false;
  const bot = n => r.players.some(p => p.bot && p.name === n);
  if (g.kind === 'golf') return g.phase === 'play' ? bot(g.players[g.turn].name) : g.phase === 'results' ? r.players.some(p => p.bot && !g.done[p.name]) : g.phase === 'rule' ? bot(g.picker) : false;
  if (g.kind === 'poker') return g.phase === 'settle' ? g.pending.some(x => bot(x.name)) : ['pre', 'flop', 'turn', 'river'].includes(g.phase) && bot(g.players[g.turn].name);
  return false;
}
function botSched(r) {
  if (BOTT.has(r.code) || !botNeeded(r)) return; BOTT.add(r.code);
  const g = r.game, quick = (g.kind === 'golf' && g.phase !== 'play') || g.phase === 'settle';
  setTimeout(() => { BOTT.delete(r.code); try { botTick(r); } catch (e) { console.error('bot', e); } }, quick ? 450 : 1100 + Math.random() * 900);
}
function botTick(r) {
  if (!DB.rooms[r.code] || !botNeeded(r)) return; const g = r.game, bot = n => r.players.some(p => p.bot && p.name === n);
  if (g.kind === 'golf') {
    if (g.phase === 'results') { r.players.filter(p => p.bot && !g.done[p.name]).forEach(p => Golf.countDone(g, p.name)); }
    else if (g.phase === 'rule') { const ev = Golf.setRule(g, Bots.golfRule()); evOf(g, ev, g.picker || 'bot'); }
    else {
      const a = g.players[g.turn], mv = Bots.golfMove(g, a.name); if (!mv) return;
      const ev = mv.op === 'draw' ? Golf.draw(g, mv.from) : mv.op === 'swap' ? Golf.swap(g, mv.idx) : mv.op === 'discard' ? Golf.discard(g) : Golf.knock(g);
      if (ev.kind === 'error') return; evOf(g, ev, a.name);
      if (ev.kind === 'hole' || ev.kind === 'over') golfCredit(r); else creditProgress(r);
    }
  } else if (g.kind === 'poker') {
    if (g.phase === 'settle') { g.pending.filter(x => bot(x.name)).map(x => x.name).forEach(n => Poker.countDone(g, n)); }
    else { const a = g.players[g.turn], ev = Poker.decide(g, a.name, Bots.pokerChoice(g, a)); if (ev.kind === 'error') return; evOf(g, ev, a.name); if (g.res && g.credHand !== g.hand) pokerCredit(r); }
  }
  touch(r);
}
const touch = r => { if (r.game && r.game.skipLog && r.game.skipLog.length) { r.skipSeq = (r.skipSeq || 0) + 1; r.skipEv = { seq: r.skipSeq, names: [...new Set(r.game.skipLog)] }; r.game.skipLog = []; }
  if (r.opts && r.opts.noDrink) autoDrink(r); r.v++; r.touched = Date.now(); save(); botSched(r); };
function roomView(r, who) {
  const g = r.game; let game = null;
  if (g) {
    if (g.kind === 'golf') game = Golf.view(g, [who].concat(who && who === r.host ? r.players.filter(p => p.test && !p.bot).map(p => p.name) : []));
    else if (g.kind === 'tower') game = Tower.view(g);
    else if (g.kind === 'bus') game = Bus.view(g);
    else if (g.kind === 'bump') game = Bump.view(g);
    else if (g.kind === 'cross') game = Cross.view(g);
    else if (g.kind === 'kings') game = Kings.view(g);
    else if (g.kind === 'poker') game = Poker.view(g, [who].concat(who && who === r.host ? r.players.filter(p => p.test && !p.bot).map(p => p.name) : []));
    else {
    const { deck, discard, ...rest } = g;
    game = JSON.parse(JSON.stringify(rest));
    game.deck = deck.map(c => ({ r: c.r })).sort((a, b) => a.r - b.r);      // composition only (for hints) — never the order
    }
  }
  return { code: r.code, v: r.v, kind: r.kind || 'deathbox', host: r.host, opts: r.opts, game, notice: r.notice || null, emo: r.emo || [], cardEv: r.cardEv || null, defEv: r.defEv || null, effects: (r.effects || []).map(e => ({ by: e.by, id: e.id, targets: e.targets, line: e.line })), skipEv: r.skipEv || null, loadout: (who && r.loadout && r.loadout[who]) || [], token: (who && r.tokenOn && r.tokenOn[who]) || 0, cardPending: r.cardPending ? { seq: r.cardPending.seq, by: r.cardPending.by, id: r.cardPending.id, sec: r.cardPending.sec, targets: r.cardPending.targets, closed: r.cardPending.closed, whole: !!r.cardPending.whole, noDefend: !!r.cardPending.noDefend } : null, cardUsed: r.cardUse && r.game && r.cardUse[r.game.gid] || null,
    players: r.players.map(p => { const u = p.test ? null : user(p.name);
      return { id: p.id, name: p.name, test: !!p.test, bot: !!p.bot, avaColor: u ? (u.avaColor || null) : null, nc: u ? itemSel(u).name : null, ai: u ? itemSel(u).ava : null,
        private: !!(u && u.private), stats: (u && !u.private) ? u.stats : null, ...(u ? cosm(u) : { creator: false, badgePick: null }) }; }) };
}
function deleteRoom(code) {
  const r = DB.rooms[code]; if (!r) return;
  delete DB.rooms[code];
  Object.values(DB.users).forEach(u => { if (u.room === code) u.room = null; });
  save();
}
function leaveRoom(u) {
  const r = u.room && DB.rooms[u.room]; u.room = null; save(); if (!r) return;
  const g = r.game, playing = !!g && !g.over;
  if (playing && r.host === u.username) {                  // the host leaving a running game ends it for everyone
    r.players.filter(p => !p.test && p.name !== u.username).forEach(p => { const o = user(p.name); if (o) o.notice = '@' + u.username + ' (the host) left — the game ended'; });
    return deleteRoom(r.code);
  }
  r.players = r.players.filter(p => p.name !== u.username);
  let text = null;
  if (playing) {                                            // anyone else: the game goes on without them, their stats stay on the board
    const gp = g.players.find(p => p.name === u.username);
    if (gp && g.kind === 'cross') { Cross.onLeave(g, u.username); text = '@' + u.username + ' left the game'; }
    else if (gp && g.kind === 'kings') { Kings.onLeave(g, u.username); text = '@' + u.username + ' left the game'; }
    else if (gp && g.kind === 'poker') { Poker.onLeave(g, u.username); text = '@' + u.username + ' left the game'; }
    else if (gp && g.kind === 'bump') { Bump.onLeave(g, u.username); text = '@' + u.username + ' left the game'; }
    else if (gp && g.kind === 'bus') { Bus.onLeave(g, u.username); text = '@' + u.username + ' left the game'; }
    else if (gp && g.kind === 'tower') { Tower.onLeave(g, u.username); text = '@' + u.username + ' left the game'; }
    else if (gp && g.kind === 'golf') { Golf.onLeave(g, u.username); text = '@' + u.username + ' left the game'; golfCredit(r); }
    else if (gp) {
      gp.left = true; text = '@' + u.username + ' left the game';
      if (g.players[g.turn] === gp) {                       // it was their turn (maybe mid-count): finish it for them and move on
        if (g.phase === 'count') Engine.resolveCount(g);
        if (g.phase === 'keep') Engine.keep(g, Engine.shuffleIds(g.piles.map(p => p.id)).slice(0, g.keepN));   // they left mid-choice: keep a random set for them
        if (!g.over) { g.streak = 0; Engine.nextTurn(g); }
        evOf(g, { kind: 'kept' }, u.username);
      }
      creditProgress(r);
    }
  }
  const real = r.players.filter(p => !p.test);
  if (!real.length) return deleteRoom(r.code);
  if (text) r.notice = { seq: ((r.notice || {}).seq || 0) + 1, text };
  if (r.host === u.username) r.host = real[0].name;         // (lobby or finished game) hand the host role on
  touch(r);
}
function pokerCredit(r) {
  const g = r.game; g.credHand = g.hand;
  g.res.rows.forEach(row => { const u = realUser(r, row.name); if (!u) return; const k = gxs(u).poker[g.house ? 'solo' : 'multi'], en = entry(u, r).pk; k.h++; en[g.house ? 'sh' : 'mh']++; if (row.kind === 'win') { k.w++; en[g.house ? 'sw' : 'mw']++; } });
}
function golfCredit(r) {                // hole just finished? hand its drinks to the real players' stats and game log
  const g = r.game; if (!g || g.kind !== 'golf' || g.solo) return;
  const done = g.card.length; g.credHoles = g.credHoles || 0;
  while (g.credHoles < done) {
    const h = g.card[g.credHoles++];
    for (const n of Object.keys(h.rows)) { const seat = r.players.find(s => s.name === n), u = seat && !seat.test && user(n); if (!u) continue;
      const rw = h.rows[n], eqq = (r.opts && r.opts.noDrink) ? 0 : rw.eq; u.stats.count += eqq; const en = entry(u, r); en.count += eqq;
      if (!rw.left) { const gs = gst(u); gs.holes++; gs.par = (gs.par || 0) + (h.par || 0); gs.sum += rw.score; gs.count += eqq; gs.low = gs.low === null ? rw.score : Math.min(gs.low, rw.score); gs.high = gs.high === null ? rw.score : Math.max(gs.high, rw.score);
        en.gh++; en.gs += rw.score; en.gl = en.gl === null ? rw.score : Math.min(en.gl, rw.score); en.gx = en.gx === null ? rw.score : Math.max(en.gx, rw.score); } }
  }
  creditProgress(r);
}
function gpOf(u) { const r = u.room && DB.rooms[u.room], g = r && r.game; return (g && !g.over) ? g.players.find(p => p.name === u.username) || null : null; }
function seatOf(r, u) { return r.players.find(p => p.name === u.username); }
function canAct(r, u) {
  const g = r.game; if (!g || g.over) return false;
  const actor = g.players[g.turn], seat = r.players.find(p => p.id === actor.id);
  return actor.name === u.username || !!(seat && seat.test && !seat.bot && r.host === u.username);
}
/* Manual beers: a logged beer belongs to the game you're in (every game except Tipsy Tower, which has no counter).
   entry.mb is that game's manual total, and it's also part of entry.beers and of the per-game and overall stats. */
function manualTarget(u) {
  const r = u.room && DB.rooms[u.room], g = r && r.game; if (!g || !g.players.some(p => p.name === u.username)) return null;
  const kind = g.kind || 'deathbox'; if (kind === 'tower') return null;
  if (kind === 'deathbox' || kind === 'golf' ? g.solo : !keepStats(r, kind)) return null;
  return { r, g, kind };
}
function bumpManual(u, e, delta, liveRoom) {          // change a game's manual beers by delta (never below 0); overall stats.beers is the caller's job
  const r2 = v => Math.round(v * 100) / 100, old = e.mb || 0, now = Math.max(0, Math.min(200, r2(old + delta))), d = r2(now - old);
  if (!d) return 0;
  e.mb = now; e.beers = Math.max(0, r2((e.beers || 0) + d));
  if (e.kind === 'golf') gst(u).beers = Math.max(0, r2(gst(u).beers + d)); else if (e.kind && e.kind !== 'deathbox') gxs(u)[e.kind].beers = Math.max(0, r2(gxs(u)[e.kind].beers + d));
  const g = liveRoom && liveRoom.game, p = g && g.players.find(x => x.name === u.username); if (p) p.beers = Math.max(0, r2((p.beers || 0) + d));
  return d;
}
function gemAdjust(t, txt) {               // "50" adds, "-50" subtracts, never below 0
  const m = /^\s*([+-]?)\s*(\d{1,9})\s*$/.exec(String(txt == null ? '' : txt)); if (!m) return false;
  const d = (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10), cur = coinsOf(t), target = Math.max(0, cur + d);
  const base = (t.coinPeak || 0) + (t.lvCoinPeak || 0) + (t.coinBonus || 0) - (t.coinSpent || 0);
  t.coinOffset = target - base; return true;
}
function adminList() { return Object.values(DB.users).map(x => ({ username: x.username, items: Array.isArray(x.itemsBought) ? x.itemsBought : [], gems: coinsOf(x), lv: shownLv(x), xp: Lv.xpOf(x, gst, gxs), avaColor: x.avaColor || null, cb: cosShown(x, 'b'), cl: cosShown(x, 'l'), premium: !!x.premium, own: cosOwned(x), gopen: gamesOwned(x), pv: x.photo ? (x.photoV || 1) : 0, tag: x.tag || null, games: Math.round(x.stats.games || 0), created: x.created || 0, online: !!x.room })).sort((a, b) => a.username.localeCompare(b.username)); }
function deleteUser(u) {
  if (u.room) leaveRoom(u);
  const k = key(u.username); delete DB.users[k];
  Object.values(DB.users).forEach(x => { x.friends = drop(x.friends || [], u.username); });
  Object.keys(DB.tokens).forEach(t => { if (key(DB.tokens[t]) === k) delete DB.tokens[t]; });
}
function entry(u, r) {                 // this player's log row for the game in room r (created on first activity)
  const g = r.game; g.gid = g.gid || (Date.now().toString(36) + crypto.randomBytes(3).toString('hex'));
  if (!Array.isArray(u.glog)) u.glog = [];
  let e = u.glog.find(x => x.id === g.gid);
  if (!e) { e = { id: g.gid, kind: g.kind || 'deathbox', gh: 0, gs: 0, gl: null, gx: null, ts: Date.now(), players: g.players.map(p => p.name), correct: 0, wrong: 0, count: 0, longest: 0, hints: 0, frac: 0, counted: false, beers: 0, mb: 0, tp: 0, tf: 0, bw: 0, bc: 0, ph: 0, pl: 0, kd: 0, kk: 0, gxc: 0, pk: { sh: 0, sw: 0, mh: 0, mw: 0 }, cx: { h: 0, c: 0 } }; u.glog.unshift(e); if (u.glog.length > 150) u.glog.length = 150; }
  return e;
}
function creditProgress(r) {            // fractional-game credit + finished-game count, for every real player
  const g = r.game; if (!g || g.solo) return;
  const f = (g.kind === 'golf' ? Golf : Engine).progress(g), d = f - (g.credited || 0), real = r.players.filter(p => !p.test).map(p => user(p.name)).filter(Boolean);
  if (d > 1e-6) { real.forEach(u => { u.stats.gamesFrac = (u.stats.gamesFrac || 0) + d; entry(u, r).frac += d; }); g.credited = f; }
  if (g.over && !g.counted) { g.counted = true; real.forEach(u => { u.stats.games++; if (g.kind === 'golf') gst(u).games++; entry(u, r).counted = true; }); }
}
function evOf(g, ev, actorName) {
  g.evSeq = (g.evSeq || 0) + 1;
  const o = { seq: g.evSeq, actor: actorName, kind: ev.kind };
  for (const k of ['slotId', 'card', 'ok', 'free', 'reshuffle', 'colorOnly', 'pile', 'dir', 'top', 'idx', 'knocked', 'empty', 'hole', 'name', 'rule', 'picker', 'out', 'streak', 'run', 'n', 'size', 'tie', 'from', 'to', 'piles', 'deck', 'kept', 'keep', 'over']) if (ev[k] !== undefined && k !== 'to') o[k] = ev[k];
  if (ev.kind === 'shrink') o.to = ev.to;
  if (ev.kind === 'swap' || ev.kind === 'discard' || ev.kind === 'knock') o.to = ev.to;
  if (ev.passed) { o.passed = true; o.to = ev.to; }
  g.ev = o; return o;
}

/* ---------- API ---------- */
async function api(req, res, url) {
  const p = url.pathname.slice(4), q = url.searchParams;
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization,Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' }); return res.end(); }
  let b = {}; if (req.method === 'POST') { try { b = await readBody(req); } catch (e) { return fail(res, 400, 'Bad request'); } }

  if (p.startsWith('/photo/') && req.method === 'GET') {            // profile pictures: small JPEGs, cached hard (the URL carries a version)
    const u = user(decodeURIComponent(p.slice(7))); if (!u || !u.photo) return fail(res, 404, 'No photo');
    const buf = Buffer.from(u.photo.split(',')[1], 'base64');
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable' }); return res.end(buf);
  }
  if (p === '/check') { const v = (q.get('u') || '').trim().toLowerCase(); const cu = user(v); return send(res, 200, { state: !NAME_RE.test(v) ? 'invalid' : (cu || Bots.isBotName(v)) ? 'taken' : 'ok', plen: cu ? (cu.pl || 6) : 6 }); }
  if (p === '/signup') {
    const name = String(b.username || '').trim().toLowerCase(), pass = String(b.passcode || '');
    if (!NAME_RE.test(name)) return fail(res, 400, '3–16 lowercase letters, numbers or underscores.');
    if (!/^\d{6}$/.test(pass)) return fail(res, 400, 'Passcode must be 6 digits.');
    if (user(name) || Bots.isBotName(name)) return fail(res, 409, '@' + name + ' is already taken.');
    const salt = crypto.randomBytes(16).toString('hex');
    const u = { username: name, salt, hash: hashPass(pass, salt), pl: 6, avaColor: null, stats: blankStats(), friends: [], room: null, created: Date.now(), coinBonus: 2500, rr1: 1, upXp1: 1, upXp2: 1, grant25: 1, reset7: 1, pq: { rare: 1, epic: 1, legendary: 1 }, launch1: 1, wheelWelcome: 1, wheelBank: 3, wheelDay: etParts().key, wheelDayLeft: 0, capsZero: 1, fresh2: 1, fresh3: 1, lvPay: 1, welcome3: 1, welcomeG: 1, welcomeLeft: 3, chestAt: 0 };
    DB.users[key(name)] = u; const token = newToken(u); save();
    return send(res, 200, { token, me: meView(u) });
  }
  if (p === '/login') {
    const u = user(b.username), k = key(b.username), f = fails[k] || (fails[k] = { n: 0, until: 0 });
    if (f.until > Date.now()) return fail(res, 429, 'Too many wrong passcodes. Try again in ' + Math.ceil((f.until - Date.now()) / 1000) + ' seconds.');
    if (!u) return fail(res, 404, 'No account with that username.');
    const ok = /^\d{4,6}$/.test(String(b.passcode)) && crypto.timingSafeEqual(Buffer.from(hashPass(String(b.passcode), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
    if (!ok) { f.n++; if (f.n >= 5) { f.until = Date.now() + 30000; f.n = 0; return fail(res, 429, 'Too many wrong passcodes. Try again in 30 seconds.'); } return fail(res, 401, 'Wrong passcode. ' + (5 - f.n) + ' tries left.'); }
    f.n = 0; return send(res, 200, { token: newToken(u), me: meView(u) });
  }

  // everything below needs a signed-in user
  const tok = (req.headers.authorization || '').replace(/^Bearer /, ''), me = user(DB.tokens[tok]);
  if (!me) return fail(res, 401, 'Signed out');

  if (CARDS_OFF && (/^\/(card|token)\//.test(p) || p === '/shop/deal' || p === '/deck/save')) return fail(res, 410, 'Cards have been removed from Bargo.');
  if (p === '/mystery/open') {
    const T = { basic: { price: 1500, w: { common: 50, rare: 33, epic: 14, legendary: 3 } }, rare: { price: 4500, w: { rare: 50, epic: 40, legendary: 10 } }, legend: { price: 14000, w: { epic: 34, legendary: 63, champion: 3 } } }[String(b.tier || '')];
    if (!T) return fail(res, 400, 'Unknown box.'); if (coinsOf(me) < T.price) return fail(res, 400, 'You need ' + T.price.toLocaleString('en-US') + ' bottlecaps.');
    const pool = ITEMS.filter(d => !d.free && !itemOwned(me, d.id)).map(d => ({ kind: 'item', id: d.id, r: d.r })).concat(EMOTES.filter(e => !e.free && !emoteOwned(me, e.id)).map(e => ({ kind: 'emote', id: e.id, r: e.r })));
    if (!pool.length) return fail(res, 400, 'You already own everything.');
    const order = ['common', 'rare', 'epic', 'legendary', 'champion']; let r = wpick(T.w), pick = null;
    for (let tries = 0; tries < 4 && !pick; tries++) { const L = pool.filter(x => x.r === r); if (L.length) pick = L[Math.floor(Math.random() * L.length)]; else r = order[Math.max(0, order.indexOf(r) - 1)]; }
    if (!pick) pick = pool[Math.floor(Math.random() * pool.length)];
    me.coinSpent = (me.coinSpent || 0) + T.price;
    if (pick.kind === 'item') { me.itemsBought = me.itemsBought || []; me.itemsBought.push(pick.id); } else { me.emotesBought = me.emotesBought || []; me.emotesBought.push(pick.id); }
    passSync(me); save(); return send(res, 200, { got: pick, me: meView(me) });
  }
  if (p === '/item/buy') {
    const id = String(b.id || ''), d = ITEM_DEF[id]; if (!d) return fail(res, 400, 'Unknown item.'); if (itemOwned(me, id)) return fail(res, 400, 'You already have that.');
    if (!d.price) return fail(res, 400, 'Not for sale.');
    if (coinsOf(me) < d.price) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + d.price; me.itemsBought = (me.itemsBought || []).concat([id]); save(); return send(res, 200, { me: meView(me), bought: id });
  }
  if (p === '/daily/buy') {            // today's three bundles: theme + avatar color + name color + bottlecap, 250 bottlecaps each
    const id = String(b.id || ''), V = shopDaily(me), row = V.bundles.find(x => x.id === id); if (!row) return fail(res, 400, 'That isn’t in today’s shop.');
    if (row.own) return fail(res, 400, 'You already have that bundle.'); if (coinsOf(me) < row.price) return fail(res, 400, 'You need ' + row.price.toLocaleString('en-US') + ' bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + row.price; me.itemsBought = Array.isArray(me.itemsBought) ? me.itemsBought : [];
    row.items.forEach(x => { if (!itemOwned(me, x) && !me.itemsBought.includes(x)) me.itemsBought.push(x); });
    passSync(me); save(); return send(res, 200, { me: meView(me), bought: id, items: row.items });
  }
  if (p === '/emote/equip') {          // pick up to five emotes for the in-game emote button
    const id = String(b.id || ''); if (!emoteOwned(me, id)) return fail(res, 400, 'You don’t have that emote yet.');
    let L = emoSelOf(me); if (L.includes(id)) L = L.filter(x => x !== id); else { if (L.length >= 5) return fail(res, 400, 'Your emote button holds 5. Remove one first.'); L = L.concat([id]); }
    me.emoSel = L; save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/emote/buy') {
    const id = String(b.id || ''), d = EMOTE_DEF[id]; if (!d) return fail(res, 400, 'Unknown emote.'); if (emoteOwned(me, id)) return fail(res, 400, 'You already have that.');
    if (coinsOf(me) < d.price) return fail(res, 400, 'Not enough bottlecaps.'); me.coinSpent = (me.coinSpent || 0) + d.price; me.emotesBought = (me.emotesBought || []).concat([id]); save(); return send(res, 200, { me: meView(me), bought: id });
  }
  if (p === '/item/select') {
    const id = String(b.id || ''), d = ITEM_DEF[id]; if (!d || !itemOwned(me, id)) return fail(res, 400, 'You don’t have that yet.');
    me.itemSel = Object.assign({}, me.itemSel || {}, { [d.k]: id }); if (d.k === 'ava') me.avaColor = d.c; save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/chest/board') {
    syncSpins(me); if (!spinView(me).ready) return fail(res, 400, 'No chests ready right now.');
    const tier = chestTierOf(me); save(); return send(res, 200, { tier });
  }
  if (p === '/mult/upgrade') return fail(res, 400, 'Multipliers can’t be upgraded.');
  if (false) {
    const m = +b.m, tr = String(b.track || ''); if (!MULT_TIERS.includes(m)) return fail(res, 400, 'Unknown multiplier.'); multsView(me);
    if (!me.seenMult.includes(m)) return fail(res, 400, 'Get that multiplier first.');
    const st = mState(me, m), cost = multCost(m, tr, st); if (cost == null) return fail(res, 400, 'That upgrade is already maxed out.');
    if (coinsOf(me) < cost) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost; if (tr === 'd') st.d++; else if (tr === 'p') st.p++; else { st.ub++; addMult(me, m); }
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/boost/activate') {
    const i = +b.i, inv = me.boostInv || []; if (!(i >= 0 && i < inv.length)) return fail(res, 400, 'That booster is gone.');
    syncBoost(me);
    const m = inv.splice(i, 1)[0]; me.boostInv = inv; addBoost(me, m); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/chest/open') {
    syncSpins(me); const sv0 = spinView(me); if (!sv0.ready) return fail(res, 400, 'No chests ready right now.');
    const kind = ['welcome', 'bonus', 'daily'].includes(b.kind) ? b.kind : null;
    if (!kind) { const timed = !((me.welcomeLeft || 0) > 0) && !((me.bonusSpins || 0) > 0); const out = chestOpen(me, timed); useSpin(me); save(); return send(res, 200, { reward: out, me: meView(me) }); }
    const have = sv0[kind] || 0, n = Math.min(have, Math.max(1, Math.floor(+b.n) || 1)); if (n < 1) return fail(res, 400, 'No chests of that kind.');
    const tot = { tier: null, caps: 0, xp: 0, boost: null, boosts: [], cards: [], n };
    for (let i = 0; i < n; i++) { const r = chestOpen(me, kind === 'daily'); if (!tot.tier) tot.tier = r.tier; tot.caps += r.caps; tot.xp += r.xp; if (r.boost) tot.boosts.push(r.boost);
      r.cards.forEach(c => { const e = tot.cards.find(x => x.card === c.card); if (e) e.uses += c.uses; else tot.cards.push({ ...c }); });
      if (kind === 'welcome') { me.welcomeLeft = Math.max(0, (me.welcomeLeft || 0) - 1); if (me.welcomeLeft === 0) me.chestAt = Date.now(); } else if (kind === 'bonus') me.bonusSpins = Math.max(0, (me.bonusSpins || 0) - 1); else me.chestAt = Date.now(); }
    tot.boost = tot.boosts[0] || null; save(); return send(res, 200, { reward: tot, me: meView(me) });
  }
  if (p === '/premium/buy') {
    const plus = !!b.skip, have = hasPremium(me), cost = plus ? (have ? PLUS_PRICE - PREM_PRICE : PLUS_PRICE) : PREM_PRICE;
    if (have && !plus) return fail(res, 400, 'You already have premium.');
    if (plus && me.plusCard) return fail(res, 400, 'You already have Premium+.');
    if (coinsOf(me) < cost) return fail(res, 400, 'You need ' + cost.toLocaleString('en-US') + ' bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost; if (!have) { me.premium = true; me.premG2 = 0; }
    if (plus) { const to = Math.min(75, realLv(me) + 15); me.xpBonus = (me.xpBonus || 0) + Math.max(0, Lv.xpFor(to) - Lv.xpOf(me, gst, gxs)); me.plusCard = 1; }
    passSync(me); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/premium/pick') {
    if (!hasPremium(me)) return fail(res, 400, 'Premium only.'); if (me.p7 || me.ass7) return fail(res, 400, 'You already picked.');
    const id = String(body.card || ''); if (!['finish', 'shield', 'asshole'].includes(id)) return fail(res, 400, 'Pick one of the three cards.');
    me.p7 = id; unlimCard(me, id); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/level/skip') {
    const L = realLv(me); if (L >= 750) return fail(res, 400, 'You are already at the top of the pass.');
    const T = Math.min(750, Math.max(L + 1, Math.floor(+b.to) || L + 1)); let cost = 0; for (let i = L + 1; i <= T; i++) cost += skipCost(i);
    if (coinsOf(me) < cost) return fail(res, 400, 'You need ' + cost.toLocaleString('en-US') + ' bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost; me.xpBonus = (me.xpBonus || 0) + Math.max(0, Lv.xpFor(T) - Lv.xpOf(me, gst, gxs)); passSync(me); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/game/unlock') {
    const ids = b.all ? Object.keys(GAME_LOCK) : [String(b.id || '')]; if (!ids.every(g => GAME_LOCK[g])) return fail(res, 400, 'Unknown game.');
    const need = ids.filter(g => !gamesOwned(me).includes(g)); if (!need.length) return fail(res, 400, 'Already unlocked.');
    const cost = b.all ? GAME_ALL : GAME_PRICE; if (coinsOf(me) < cost) return fail(res, 400, 'You need ' + cost.toLocaleString('en-US') + ' bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost; me.games = gamesOwned(me).concat(need); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/store/order') {             // a player pressed checkout on a gem pack: the creator sees it and adds the gems
    const pk = PACKS.find(x => x.id === String(b.pack || '')); if (!pk) return fail(res, 400, 'Unknown pack.');
    DB.orders = DB.orders || []; if (DB.orders.filter(o => o.status === 'pending' && key(o.user) === key(me.username)).length >= 5) return fail(res, 400, 'You already have several orders waiting.');
    DB.orders.push({ id: crypto.randomBytes(4).toString('hex'), user: me.username, pack: pk.id, price: pk.price, gems: pk.gems, bonus: pk.bonus, snipe: !!pk.snipe, t: Date.now(), status: 'pending' }); save(); return send(res, 200, { ok: true });
  }
  if (p === '/obj/claim') {
    const it = objView(me).weeks.flatMap(w => w.items || []).find(x => x.id === String(b.id || '')); if (!it) return fail(res, 404, 'Unknown objective.');
    if (it.claimed) return fail(res, 400, 'Already claimed.'); if (it.cur < it.target) return fail(res, 400, 'Not finished yet.');
    me.objDone = me.objDone || {}; me.objDone[it.id] = 1; const og = it.xp; me.xpBonus = (me.xpBonus || 0) + og; save(); return send(res, 200, { xp: og, me: meView(me) });
  }
  if (p === '/shop/deal') {
    const ds = dealsOf(), d = ds.find(x => x.slot === Math.floor(+b.slot)); if (!d) return fail(res, 400, 'Unknown card.');
    if (me.dealDay !== d.key) { me.dealDay = d.key; me.dealGot = []; } if (me.dealGot.includes(d.slot)) return fail(res, 400, 'You already bought that card today.'); if (coinsOf(me) < d.price) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + d.price; me.dealGot.push(d.slot); Lv.syncCards(me, realLv(me));
    me.cardLv = me.cardLv || {}; if (!Array.isArray(me.seenCards)) me.seenCards = []; if (!me.seenCards.includes(d.id)) me.seenCards.push(d.id);
    const had = Lv.lvOfCard(me, d.id); if (d.lvl > had) { Lv.setCardLv(me, d.id, d.lvl); Lv.grantCard(me, d.id, Math.max(1, Lv.usesAtLv(d.id, d.lvl) - (had ? Lv.usesAtLv(d.id, had) : 0))); } else Lv.grantCard(me, d.id, Lv.startUses(d.id));
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/deck/save') {
    const ids = [...new Set((Array.isArray(b.cards) ? b.cards : []).map(x => String(x || '')))].slice(0, DECK_MAX); Lv.syncCards(me, realLv(me));
    if (ids.some(id => !(me.cards || []).some(c => c.id === id && c.left > 0))) return fail(res, 400, 'You don’t have one of those cards.');
    { const le = lineupErr(ids); if (le) return fail(res, 400, le); }
    me.deck = ids; save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/token/upgrade') {
    tokSync(me); if (!((me.tok || {}).auto > 0)) return fail(res, 400, 'You have no upgrade tokens.');
    const id = String(b.id || ''), def = Lv.defOf(id); if (!def || !(me.seenCards || []).includes(id)) return fail(res, 400, 'Discover that card first.'); if (!Lv.canUp(id)) return fail(res, 400, 'That card can’t be upgraded.');
    const T = Lv.levelsOf(me, id), pickK = String(b.track || ''), low = pickK ? (Lv.tracksOfId(id).includes(pickK) && T[pickK] < 6 ? pickK : null) : Lv.tracksOfId(id).filter(k => T[k] < 6).sort((x, y) => T[x] - T[y])[0]; if (!low) return fail(res, 400, 'All three tracks are maxed. Use the top-level upgrade with bottlecaps.');
    me.tok.auto--; Lv.cardT(me, id)[low]++; if (low === 'U') Lv.grantCard(me, id, 1); Lv.syncLv(me, id);
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/token/uses') {
    tokSync(me); const have = (me.tok || {}).wild || 0, n = Math.floor(+b.n) || 0; if (n < 1 || n > have) return fail(res, 400, 'You only have ' + have + ' wild uses.');
    const id = String(b.id || ''), def = Lv.defOf(id); if (!def || !(me.seenCards || []).includes(id)) return fail(res, 400, 'Discover that card first.');
    if (Lv.lvOfCard(me, id) >= 7) return fail(res, 400, 'That card is already unlimited.');
    me.tok.wild -= n; Lv.grantCard(me, id, n); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/obj/bonus') {
    const w = objView(me).weeks.find(x => x.n === Math.floor(+b.n)); if (!w || !w.bonus) return fail(res, 404, 'Unknown stage.');
    if (w.bonus.claimed) return fail(res, 400, 'Already claimed.'); if (!w.bonus.ready) return fail(res, 400, 'Claim all objectives first.');
    me.objDone = me.objDone || {}; me.objDone['b' + w.n] = 1; grantPrize(me, OBJ_PRIZE[w.n - 1]); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/obj/mythic') {
    const id = String(b.card || ''); if (!((me.mythPick || 0) > 0)) return fail(res, 400, 'No mythic pick waiting.'); if (!MYTH_PICKS.includes(id)) return fail(res, 400, 'Pick one of the two mythic cards.');
    me.mythPick--; unlimCard(me, id); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/daily/claim') {
    const D = dailyView(me), it = D.items.find(x => x.id === String(b.id || '')); if (!it) return fail(res, 404, 'Unknown task.');
    if (it.claimed) return fail(res, 400, 'Already claimed.'); if (it.cur < it.target) return fail(res, 400, 'Not finished yet.');
    me.dayDone.ids[it.id] = 1; me.xpBonus = (me.xpBonus || 0) + it.xp; me.coinBonus = (me.coinBonus || 0) + it.gems; save(); return send(res, 200, { xp: it.xp, gems: it.gems, me: meView(me) });
  }
  if (p === '/daily/bonus') {
    const D = dailyView(me); if (D.bonus.claimed) return fail(res, 400, 'Already claimed.'); if (!D.bonus.ready) return fail(res, 400, 'Claim all 3 daily tasks first.');
    me.dayDone.ids.bonus = 1; me.coinBonus = (me.coinBonus || 0) + DAILY_BONUS_GEMS; grantPrize(me, [{ k: 'chest', t: 'epic', n: 1 }]); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/season/claim') {
    const S = seasonView(me), G = S.games.find(x => x.items.some(i => i.id === String(b.id || ''))); if (!G) return fail(res, 404, 'Unknown objective.');
    const it = G.items.find(i => i.id === String(b.id)); if (it.claimed) return fail(res, 400, 'Already claimed.'); if (it.cur < it.target) return fail(res, 400, 'Not finished yet.');
    me.objDone = me.objDone || {}; me.objDone[it.id] = 1; me.xpBonus = (me.xpBonus || 0) + it.xp; me.coinBonus = (me.coinBonus || 0) + it.gems;
    let rank = false; if (G.items.every(i => i.id === it.id || i.claimed) && !me.objDone['s1r' + G.g]) {      // the last objective of a game ranks you up automatically
      me.objDone['s1r' + G.g] = 1; rank = true; const L = realLv(me); me.xpBonus += Math.max(0, Lv.xpFor(Math.min(Lv.MAXL, L + 1)) - Lv.xpOf(me, gst, gxs)); passSync(me); }
    save(); return send(res, 200, { xp: it.xp, gems: it.gems, rank, me: meView(me) });
  }
  if (p === '/pchest/open') {
    const tier = String(b.tier || ''), T = CHEST_TIERS.find(t => t.id === tier); passSync(me); const have = (me.pq || {})[tier] || 0; if (!T || have < 1) return fail(res, 400, 'No chests of that kind.');
    const n = Math.min(have, Math.max(1, Math.floor(+b.n) || 1)), min = tier === 'common' ? 0 : tier === 'champion' ? 2 : 1; syncBoost(me);
    const out = { tier, caps: 0, xp: 0, boost: null, boosts: [], cards: [], n };
    for (let i = 0; i < n; i++) { const r = chestRoll(me, T, min); out.caps += r.caps; out.xp += r.xp; if (r.boost) out.boosts.push(r.boost); r.cards.forEach(c => { const e = out.cards.find(x => x.card === c.card); if (e) e.uses += c.uses; else out.cards.push({ ...c }); }); }
    me.pq[tier] = have - n; save(); return send(res, 200, { reward: out, me: meView(me) });
  }
  if (p === '/schest/open') {
    const k = String(b.kind || ''), G = SCHEST[k]; if (!G) return fail(res, 400, 'Unknown chest.'); const n = Math.floor(+b.n || 1); if (!(n >= 1 && n <= 50)) return fail(res, 400, 'Pick 1 to 50 chests.');
    const cost = Math.round(G.cost * n * (1 - bulkDisc(n))); if (coinsOf(me) < cost) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost;
    const out = { tier: k, caps: 0, xp: 0, boost: null, boosts: [], cards: [], cost, n };
    for (let i = 0; i < n; i++) { const r = shopChestOpen(me, k); out.caps += r.caps; out.xp += r.xp; if (r.boost) out.boosts.push(r.boost);
      r.cards.forEach(c => { const e = out.cards.find(x => x.card === c.card); if (e) e.uses += c.uses; else out.cards.push({ ...c }); }); }
    save(); return send(res, 200, { reward: out, me: meView(me) });
  }
  if (p === '/mult/sell') {
    const m = +b.m, inv = me.boostInv || [], have = inv.filter(x => x === m).length; if (!MULT_TIERS.includes(m) || !have) return fail(res, 400, 'You don’t have that multiplier.');
    const n = b.n === 'all' ? have : Math.floor(+b.n); if (!(n >= 1 && n <= have)) return fail(res, 400, 'Pick how many to sell.');
    const gain = n * Math.round(usePrice(m) * .25); let left = n; me.boostInv = inv.filter(x => x !== m || (left-- <= 0));
    me.coinBonus = (me.coinBonus || 0) + gain; save(); return send(res, 200, { me: meView(me), gain, sold: n });
  }
  if (p === '/shop/bulk') {
    const n = Math.floor(+b.n); if (!(n >= 1 && n <= 50)) return fail(res, 400, 'Pick 1 to 50 chests.');
    const cost = bulkCost(n); if (coinsOf(me) < cost) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost; me.bonusSpins = (me.bonusSpins || 0) + n; save(); return send(res, 200, { me: meView(me), bought: n, cost });
  }
  if (p === '/card/sell') {
    if (me.god) return fail(res, 400, 'Turn off unlimited cards to do that with your real cards.');
    const id = String(b.id || ''), c = (me.cards || []).find(x => x.id === id); if (!c || c.left < 1) return fail(res, 400, 'You don’t have that card.');
    if (Lv.lvOfCard(me, id) >= 7) return fail(res, 400, 'Unlimited cards can’t be sold.');
    const n = b.n === 'all' ? c.left : Math.floor(+b.n); if (!(n >= 1 && n <= c.left)) return fail(res, 400, 'Pick how many uses to sell.');
    const gain = n * (SELL[Lv.rarOf(id)] || 0); c.left -= n; me.coinBonus = (me.coinBonus || 0) + gain; save();
    return send(res, 200, { me: meView(me), gain, sold: n });
  }
  if (p === '/wheel/xp') {            // the gem store XP wheel: every slice is XP; two Double slices (20% together) double every slice and respin
    const bet = Math.floor(+b.bet / 50) * 50; if (!(bet >= 50) || bet > XPW_MAX) return fail(res, 400, 'Pick 50 to ' + XPW_MAX.toLocaleString('en-US') + ' bottlecaps.');
    { const dk = etParts().key; if (me.xpwDay !== dk) { me.xpwDay = dk; me.xpwN = 0; } if ((me.xpwN || 0) >= XPW_DAILY) return fail(res, 400, 'You’ve used your ' + XPW_DAILY + ' XP wheel spins for today. Come back tomorrow.'); }
    if (coinsOf(me) < bet) return fail(res, 400, 'You need ' + bet.toLocaleString('en-US') + ' bottlecaps.');
    const unit = bet * XPW_K; me.coinSpent = (me.coinSpent || 0) + bet; me.xpwN = (me.xpwN || 0) + 1;
    let x = Math.random() * 100, idx = 0; for (let i = 0; i < XPW_LAYOUT.length; i++) { if ((x -= XPW_LAYOUT[i].w) < 0) { idx = i; break; } }
    const S = XPW_LAYOUT[idx]; let xp = 0, caps = 0, kind = S.t;
    if (S.t === 'xp') xp = Math.max(1, Math.round(unit * S.m));
    else if (S.t === 'pass') { if (!me.premium) { me.premium = true; me.premG2 = 0; } else { xp = XPW_PASS_DUP_XP; kind = 'passdup'; } }
    else { const c = xpwChest(S.t, bet); xp = c.xp; caps = c.caps; }
    me.xpBonus = (me.xpBonus || 0) + xp; if (caps) me.coinBonus = (me.coinBonus || 0) + caps; passSync(me); save();
    return send(res, 200, { bet, unit, idx, kind, xp, caps, me: meView(me) });
  }
  if (p === '/shop/buy') {
    const it = SHOP.find(x => x.id === String(b.item || '')); if (!it) return fail(res, 400, 'Unknown item.');
    if (coinsOf(me) < it.cost) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + it.cost;
    me.tok = me.tok || {}; if (it.id === 'tokwild') me.tok.wild = (me.tok.wild || 0) + 5; else if (it.id === 'tokauto') me.tok.auto = (me.tok.auto || 0) + 1; else addMult(me, +it.id.slice(5));
    save(); return send(res, 200, { me: meView(me), bought: it.id });
  }
  if (p === '/card/upgrade') {
    if (me.god) return fail(res, 400, 'Turn off unlimited cards to do that with your real cards.');                // three tracks per card; the card level is the lowest of the three
    const id = String(b.id || ''), def = Lv.defOf(id); if (!def || !(me.seenCards || []).includes(id)) return fail(res, 400, 'Discover that card first.');
    if (!Lv.canUp(id)) return fail(res, 400, 'That card can’t be upgraded.');
    const k = String(b.track || ''), ks = Lv.tracksOfId(id), T = Lv.levelsOf(me, id), lvl = Lv.lvOfCard(me, id); let cost;
    if (k === 'top') { if (!ks.every(x => T[x] >= 6)) return fail(res, 400, 'Max all three tracks first.'); cost = Lv.topCost(id, lvl); if (cost == null) return fail(res, 400, 'That card is already at the top level.'); }
    else { if (!ks.includes(k)) return fail(res, 400, 'Unknown upgrade.'); if (T[k] >= 6) return fail(res, 400, 'That track is maxed.'); cost = Lv.trkCost(id, k, T[k]); }
    if (coinsOf(me) < cost) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost; me.xpBonus = (me.xpBonus || 0) + Math.round(cost * UPGRADE_XP); me.cardGems = (me.cardGems || 0) + cost; const t = Lv.cardT(me, id);
    if (k === 'top') { t.top = (t.top || 0) + 1; Lv.syncLv(me, id); if (lvl + 1 >= 7) { let c7 = (me.cards || []).find(x => x.id === id); if (!c7) { me.cards = me.cards || []; c7 = { id, lvl: 0, uses: 0, left: 0 }; me.cards.push(c7); } c7.left = c7.uses = 99999; } }
    else { t[k]++; if (k === 'U') Lv.grantCard(me, id, 1); Lv.syncLv(me, id); }
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/card/buy') {
    if (me.god) return fail(res, 400, 'Turn off unlimited cards to do that with your real cards.');                   // get a used-up card back at its current level; higher levels cost more
    const id = String(b.id || ''), def = Lv.defOf(id); if (!def || !(me.seenCards || []).includes(id)) return fail(res, 400, 'Discover that card first.');
    const own = (me.cards || []).find(c => c.id === id); if (own && own.left > 0) return fail(res, 400, 'You still have uses left.');
    const cost = Lv.buyCost(id, Lv.lvOfCard(me, id)); if (coinsOf(me) < cost) return fail(res, 400, 'Not enough bottlecaps.');
    me.coinSpent = (me.coinSpent || 0) + cost; me.xpBonus = (me.xpBonus || 0) + Math.round(cost * UPGRADE_XP); me.cardGems = (me.cardGems || 0) + cost; Lv.grantCard(me, id, Lv.startUses(id)); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/card/scrap') {
    if (me.god) return fail(res, 400, 'Turn off unlimited cards to do that with your real cards.');                 // throw away the upgrades and start the card from level 0 (no refund)
    const id = String(b.id || ''); if (!Lv.defOf(id) || !(me.seenCards || []).includes(id)) return fail(res, 400, 'Discover that card first.');
    if (!Lv.lvOfCard(me, id)) return fail(res, 400, 'That card has no upgrades to scrap.');
    if (Lv.lvOfCard(me, id) >= 7) return fail(res, 400, 'Unlimited is permanent and can’t be scrapped.');
    Lv.setCardLv(me, id, 0); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/card/close') {                 // a hit player closes their penalty popup, optionally with the seconds they drank
    const r0 = me.room && DB.rooms[me.room]; if (!r0) return fail(res, 404, 'gone'); pruneCard(r0); const c = r0.cardPending;
    if (c && c.seq === +b.seq && c.targets.includes(me.username) && !c.closed.includes(me.username)) {
      c.closed.push(me.username); if (c.whole) { if (c.closed.length >= c.targets.length) finishPending(r0, c); touch(r0); save(); return send(res, 200, { me: meView(me), room: roomView(r0, me.username) }); }
      const cs = cardStatsOf(me), pc = (cs.per[c.id] = cs.per[c.id] || { recv: 0, est: 0, act: 0, trk: 0, estTrk: 0 });
      cs.recv++; cs.estSec += c.sec; pc.recv++; pc.est += c.sec;
      const act = Math.max(0, Math.min(900, Math.round(+b.actual || 0)));
      if (act > 0) { cs.trk++; cs.actSec += act; cs.estTrk += c.sec; pc.trk++; pc.act += act; pc.estTrk += c.sec; logBeerAmt(me, act / BEER_SEC); }
      if (c.closed.length >= c.targets.length) finishPending(r0, c);
      touch(r0); save();
    }
    return send(res, 200, { me: meView(me), room: roomView(r0, me.username) });
  }
  if (p === '/card/defend') {                // a hit player answers with a defensive card before the penalty is official
    const r0 = me.room && DB.rooms[me.room]; if (!r0) return fail(res, 404, 'gone'); pruneCard(r0); const c = r0.cardPending, g0 = r0.game;
    if (!c || c.seq !== +b.seq || !c.targets.includes(me.username) || c.closed.includes(me.username)) return fail(res, 400, 'Nothing to defend against.');
    if (c.noDefend) return fail(res, 400, 'That one can’t be answered.');
    const id = String(b.id || ''), card = (me.cards || []).find(x => x.id === id), d = Lv.defOf(id), unl = Lv.lvOfCard(me, id) >= 7;
    if (!card || !d || !d.def || (card.left < 1 && !unl)) return fail(res, 400, 'You don’t have that card.');
    if (!(r0.loadout && (r0.loadout[me.username] || []).includes(id))) return fail(res, 400, 'That card isn’t in your lineup for this game.');
    if (!unl) { card.left--; if (card.left <= 0) me.cards = me.cards.filter(x => x !== card); } cardStatsOf(me).played++;
    c.closed.push(me.username); c.defended = (c.defended || []).concat([me.username]);
    { const cd = Lv.defOf(c.id), by0 = user(c.by); if (cd && cd.refund && by0) Lv.grantCard(by0, c.id, 1); }
    c.extra = (c.extra || 0) + Lv.kickOf(Lv.levelsOf(me, id).D || 0);
    if (id === 'rev') { c.bounce = (c.bounce || []).concat([me.username]); if (c.whole) { r0.effects = (r0.effects || []).filter(e => !(e.seq === c.seq && e.targets.includes(me.username))); r0.effects.push({ seq: c.seq, by: me.username, id: c.id, targets: [c.by], line: '@' + me.username + ' reversed it! @' + c.by + ' gets it for the whole game.' }); } }
    else if (c.whole) r0.effects = (r0.effects || []).filter(e => !(e.seq === c.seq && e.targets.includes(me.username)));
    if (id === 'skipt' && g0 && !g0.over && r0.kind !== 'poker') { g0.skip = g0.skip || {}; g0.skip[me.username] = (g0.skip[me.username] || 0) + 1; }
    r0.cardSeq = (r0.cardSeq || 0) + 1; r0.defEv = { seq: r0.cardSeq, by: me.username, id, line: Lv.lineOf(id, me.username, [c.by], 0) };
    if (c.closed.length >= c.targets.length) finishPending(r0, c);
    touch(r0); save(); return send(res, 200, { me: meView(me), room: roomView(r0, me.username) });
  }
  if (p === '/card/skip') {                  // anyone stuck waiting can clear it (the player who played it, or the host)
    const r0 = me.room && DB.rooms[me.room]; if (!r0) return fail(res, 404, 'gone'); const c = r0.cardPending;
    if (c && (c.by === me.username || r0.host === me.username)) { r0.cardPending = null; touch(r0); save(); }
    return send(res, 200, { me: meView(me), room: roomView(r0, me.username) });
  }
  if (p === '/leaderboard') {              // top 10 by total XP, plus the asker's own row and true rank
    const all = Object.values(DB.users).map(x => ({ x, xp: Lv.xpOf(x, gst, gxs) })).sort((a, b) => (b.xp - a.xp) || ((a.x.created || 0) - (b.x.created || 0)));
    const row = (r, i) => ({ rank: i + 1, username: r.x.username, xp: r.xp, lv: shownLv(r.x), avaColor: r.x.avaColor || null, nc: itemSel(r.x).name, ai: itemSel(r.x).ava, cb: cosShown(r.x, 'b'), cl: cosShown(r.x, 'l'), pv: r.x.photo ? (r.x.photoV || 1) : 0 });
    const mi = all.findIndex(r => r.x === me);
    return send(res, 200, { top: all.slice(0, 10).map(row), me: mi >= 0 ? row(all[mi], mi) : null, total: all.length });
  }
  if (p === '/me') return send(res, 200, { me: meView(me) });
  if (p === '/streak/claim') {
    const v = streakView(me); if (v.claimed) return fail(res, 400, 'Already claimed today.');
    me.streak = { n: v.day, last: etParts().key }; me.coinBonus = (me.coinBonus || 0) + v.reward; const sxp = Math.floor(v.reward / 2); me.xpBonus = (me.xpBonus || 0) + sxp; save(); return send(res, 200, { gain: v.reward, xp: sxp, me: meView(me) });
  }
  if (p === '/wheel/spin') {
    wheelSync(me); if (!((me.wheelDayLeft || 0) + (me.wheelBank || 0))) return fail(res, 400, 'No spins right now.');
    if (me.wheelDayLeft) me.wheelDayLeft--; else me.wheelBank--;
    if (!me.premium && Math.random() < 0.02) { me.premium = true; me.premG2 = 0; save(); return send(res, 200, { win: 'P', me: meView(me) }); }   // 2% of gem spins: the Premium battle pass (not Premium+)
    let x = Math.random() * 100, pick = WHEEL[0]; for (const w of WHEEL) { if (x < w.w) { pick = w; break; } x -= w.w; }
    if (pick.v) me.coinBonus = (me.coinBonus || 0) + pick.v; save(); return send(res, 200, { win: pick.v, me: meView(me) });
  }
  if (p === '/profile/cosmetic') {
    const own = cosOwned(me), pick = (k, v) => { if (v === null || v === '' || v === undefined) return null; v = String(v); return own.includes(k + ':' + v) ? v : false; };
    if ('border' in b) { const v = pick('b', b.border); if (v === false) return fail(res, 400, 'You don’t own that border.'); me.cosBorder = v; }
    if ('level' in b) { const v = pick('l', b.level); if (v === false) return fail(res, 400, 'You don’t own that level style.'); me.cosLevel = v; }
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/profile/god') {
    if (!isCreator(me)) return fail(res, 403, 'Creator only.');
    godSet(me, !!b.on); save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/profile/gems') {
    if (!isCreator(me)) return fail(res, 403, 'Creator only.');
    if (!gemAdjust(me, b.amount)) return fail(res, 400, 'Enter a whole number. Use a minus sign to subtract.');
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p.startsWith('/admin/')) {
    if (!isCreator(me)) return fail(res, 403, 'Creator only.');
    if (p === '/admin/users') return send(res, 200, { users: adminList(), orders: (DB.orders || []).filter(o => o.status === 'pending') });
    if (p === '/admin/order') {
      const o = (DB.orders || []).find(x => x.id === String(b.id || '') && x.status === 'pending'); if (!o) return fail(res, 404, 'That order is already handled.');
      if (b.grant) { const t = user(o.user); if (!t) return fail(res, 404, 'That user is gone.'); t.coinBonus = (t.coinBonus || 0) + o.gems + o.bonus; o.status = 'granted'; if (o.snipe) unlimCard(t, 'snipe'); } else o.status = 'dismissed';
      o.done = Date.now(); save(); return send(res, 200, { orders: DB.orders.filter(x => x.status === 'pending'), users: adminList() });
    }
    const t = user(String(b.u || '').trim());
    if (!t) return fail(res, 404, 'No such user.');
    if (p === '/admin/profile') {            // full profile + stats of any account, for the creator
      return send(res, 200, { user: Object.assign({ username: t.username, glog: meView(t).glog, gems: coinsOf(t), premium: !!t.premium, cosOwn: cosOwned(t), avaColor: t.avaColor || null, private: false, stats: t.stats, golf: gst(t), gx: gxs(t), r9: r9of(t), xp: Lv.xpOf(t, gst, gxs), cards: cardsPub(t), deck: (Array.isArray(t.deck) ? t.deck : []).filter(id => (t.cards || []).some(c => c.id === id)), seen: t.seenCards || [] }, cosm(t)) });
    }
    if (p === '/admin/games') {             // the creator can open or close any locked game for a player
      if (!Array.isArray(b.games)) return fail(res, 400, 'Pick games.');
      t.games = [...new Set(b.games.map(String).filter(g => GAME_LOCK[g]))]; save(); return send(res, 200, { games: gamesOwned(t) });
    }
    if (p === '/admin/cosmetic') {
      if ('premium' in b) t.premium = b.premium ? 1 : 0;
      if (Array.isArray(b.own)) t.cosOwn = [...new Set(b.own.map(String).filter(x => COS_ALL.includes(x)))];
      passSync(t); save(); return send(res, 200, { premium: !!t.premium, own: cosOwned(t) });
    }
    if (p === '/admin/items') {            // the creator can give or take any customization (avatar, name, background, bottlecap color); emotes are not included
      const list = ITEMS.filter(d => !d.free).map(d => d.id); t.itemsBought = Array.isArray(t.itemsBought) ? t.itemsBought : [];
      if (b.all === true) t.itemsBought = list.slice(); else if (b.all === false) t.itemsBought = [];
      else { const id = String(b.id || ''); if (!list.includes(id)) return fail(res, 400, 'Unknown item.'); const has = t.itemsBought.includes(id); if (b.on && !has) t.itemsBought.push(id); else if (!b.on && has) t.itemsBought = t.itemsBought.filter(x => x !== id); }
      passSync(t); save(); return send(res, 200, { items: t.itemsBought });
    }
    if (p === '/admin/gems') {
      if (!gemAdjust(t, b.amount)) return fail(res, 400, 'Enter a whole number. Use a minus sign to subtract.');
      save(); return send(res, 200, { gems: coinsOf(t) });
    }
    if (p === '/admin/reset') {
      if (isCreator(t)) return fail(res, 400, 'That’s your own account.');
      const pc = String(b.passcode || ''); if (!/^\d{6}$/.test(pc)) return fail(res, 400, 'The passcode is 6 digits.');
      t.salt = crypto.randomBytes(16).toString('hex'); t.hash = hashPass(pc, t.salt); t.pl = 6; delete fails[key(t.username)];
      Object.keys(DB.tokens).forEach(k => { if (key(DB.tokens[k]) === key(t.username)) delete DB.tokens[k]; });      // signs them out everywhere
      save(); return send(res, 200, { ok: true });
    }
    if (p === '/admin/color') {
      if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color || ''))) return fail(res, 400, 'Pick a valid color.');
      t.avaColor = String(b.color); save();
      return send(res, 200, { users: adminList() });
    }
    if (p === '/admin/tag') {
      if (isCreator(t)) return fail(res, 400, 'The creator doesn’t take a tag.');
      const text = String(b.text || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16); t.tag = text || null; save();
      return send(res, 200, { users: Object.values(DB.users).map(x => ({ username: x.username, tag: x.tag || null, games: Math.round(x.stats.games || 0), created: x.created || 0, online: !!x.room })).sort((a, b) => a.username.localeCompare(b.username)) });
    }
    if (p === '/admin/delete') {
      if (isCreator(t)) return fail(res, 400, 'The creator account can’t be removed.');
      deleteUser(t); save(); return send(res, 200, { users: adminList() });
    }
    if (p === '/admin/rename') {
      const to = String(b.to || '').trim().toLowerCase();
      if (isCreator(t)) return fail(res, 400, 'The creator’s username can’t be changed.');
      if (!NAME_RE.test(to)) return fail(res, 400, '3–16 lowercase letters, numbers or underscores.');
      if (to === 'henry' || Bots.isBotName(to) || (user(to) && key(to) !== key(t.username))) return fail(res, 409, '@' + to + ' is already taken.');
      if (t.room) return fail(res, 400, '@' + t.username + ' is in a game right now. Try again when they’re out.');
      const old = t.username; delete DB.users[key(old)]; t.username = to; DB.users[key(to)] = t;
      Object.keys(DB.tokens).forEach(k => { if (key(DB.tokens[k]) === key(old)) DB.tokens[k] = to; });
      Object.values(DB.users).forEach(x => { x.friends = (x.friends || []).map(f => key(f) === key(old) ? to : f); });
      save();
      return send(res, 200, { users: Object.values(DB.users).map(x => ({ username: x.username, tag: x.tag || null, games: Math.round(x.stats.games || 0), created: x.created || 0, online: !!x.room })).sort((a, b) => a.username.localeCompare(b.username)) });
    }
    return fail(res, 404, 'Not found.');
  }
  if (p === '/logout') { delete DB.tokens[tok]; save(); return send(res, 200, {}); }
  if (p === '/profile') {
    if (typeof b.dryDefault === 'boolean') me.dryDefault = b.dryDefault;
    // Only the creator account may hand-pick which badge is shown (null = automatic, -1 = none, 0..14 = a specific tier).
    me.badgePick = null;
    if ('photo' in b) {
      if (b.photo === null) { me.photo = null; me.photoV = 0; }
      else if (typeof b.photo === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(b.photo) && b.photo.length <= 24000) { me.photo = b.photo; me.photoV = (me.photoV || 0) + 1; }
      else return fail(res, 400, 'That photo didn’t work. Try a different one.');
    }
    if (isCreator(me) && 'creatorText' in b) { const t = String(b.creatorText || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14); me.creatorText = t || null; }
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/towersets') {           // named, saved Tipsy Tower tile sets (e.g. "Family Rules") — up to the full deck, blanks allowed
    if (!Array.isArray(me.towerSets)) me.towerSets = [];
    const op = String(b.op || '');
    if (op === 'save') {
      const name = String(b.name || '').trim().slice(0, 30);
      if (!name) return fail(res, 400, 'Give it a name.');
      const tiles = (Array.isArray(b.tiles) ? b.tiles : []).slice(0, Tower.MAXC).map(Tower.cleanText);
      const i = me.towerSets.findIndex(s => s.name.toLowerCase() === name.toLowerCase());
      if (i >= 0) me.towerSets[i] = { name, tiles }; else { if (me.towerSets.length >= 20) return fail(res, 400, 'You’ve saved 20 sets already — delete one first.'); me.towerSets.push({ name, tiles }); }
    } else if (op === 'delete') {
      const name = String(b.name || '');
      me.towerSets = me.towerSets.filter(s => s.name !== name);
    } else return fail(res, 400, 'Bad request');
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/beer') {
    { const rr9 = me.room && DB.rooms[me.room]; if (rr9 && rr9.game && (rr9.kind === 'tower' || rr9.kind === 'kings')) return fail(res, 400, 'Beers are not tracked in this game.'); }      // the fun games never touch estimates or manual beers
    { const rr0 = me.room && DB.rooms[me.room]; if (rr0 && rr0.game && rr0.opts && rr0.opts.noDrink) return fail(res, 400, 'Drinking is off in this game.'); }            // manual beer log. 'add' takes an amount 0.01–1 (hold the glass: halfway = 0.5); 'remove' undoes the last entry
    const now = Date.now(), r2 = v => Math.round(v * 100) / 100; me.stats.beers = Math.max(0, r2(+me.stats.beers || 0));
    if (!Array.isArray(me.beerLog)) me.beerLog = [];
    if (!Array.isArray(me.beerLogG)) me.beerLogG = [];
    if (me.beerLogG.length !== me.beerLog.length) me.beerLogG = me.beerLog.map(() => null);
    if (b.op === 'add') {
      const amt = r2(Math.max(0, Math.min(b.typed ? 20 : 1, +b.amt)));
      if (!(amt >= 0.01)) return fail(res, 400, 'Hold a little longer.');
      if (now - (lastBeer[me.username] || 0) < 400) return fail(res, 429, 'Slow down.');
      lastBeer[me.username] = now;
      const tg = manualTarget(me), e = tg ? entry(me, tg.r) : null;
      me.stats.beers = Math.min(100000, r2(me.stats.beers + amt)); if (e) bumpManual(me, e, amt, tg.r); else { const gp = gpOf(me); if (gp) gp.beers = r2((gp.beers || 0) + amt); }
      me.beerLog.push(amt); me.beerLogG.push(e ? e.id : null); if (me.beerLog.length > 30) { me.beerLog.shift(); me.beerLogG.shift(); }
    } else if (b.op === 'remove') {
      const last = me.beerLog.length ? me.beerLog.pop() : Math.min(1, me.stats.beers), gid = me.beerLogG.length ? me.beerLogG.pop() : null;
      const e = gid && (me.glog || []).find(x => x.id === gid), rr1 = me.room && DB.rooms[me.room];
      const took = e ? -bumpManual(me, e, -last, rr1 && rr1.game && rr1.game.gid === gid ? rr1 : null) : last;      // if the game's manual beers were already edited down, only take off what's left
      if (!e) { const gp = gpOf(me); if (gp) gp.beers = Math.max(0, r2((gp.beers || 0) - last)); }
      me.stats.beers = Math.max(0, r2(me.stats.beers - took));
    } else return fail(res, 400, 'Bad request');
    const rr = me.room && DB.rooms[me.room]; if (rr) touch(rr);
    save(); return send(res, 200, { me: meView(me) });
  }
  if (p === '/card/use') {
    const r = me.room && DB.rooms[me.room], g = r && r.game;
    if (!g || g.over) return fail(res, 400, 'Cards can only be played during a multiplayer game.');
    if (r.opts && r.opts.noDrink) return fail(res, 400, 'Cards are for games with drinking on.');
    pruneCard(r); if (r.cardPending) return fail(res, 400, 'Finish the card that is being played first.');
    const actor = g.players[g.turn]; if (actor && actor.name !== me.username) return fail(res, 400, 'Cards can only be played on your turn.');
    const others = r.players.filter(p => !p.bot && !p.test && p.name !== me.username);
    if (!others.length) return fail(res, 400, 'Cards need at least one other real player in the room.');
    resetTestCards(me); Lv.syncCards(me, realLv(me));
    const id = String(b.id || ''), card = (me.cards || []).find(c => c.id === id), def = Lv.defOf(id), unl = Lv.lvOfCard(me, id) >= 7;
    if (!card || !def || (card.left < 1 && !unl)) return fail(res, 400, 'You don’t have that card.');
    if (def.def) return fail(res, 400, 'Defensive cards are played when a card hits you.');
    if (!(r.loadout && (r.loadout[me.username] || []).includes(id))) return fail(res, 400, 'That card isn’t in your lineup for this game. Pick them in the lobby by tapping your name.');
    const lvl0 = Lv.lvOfCard(me, id), mine0 = ((r.cardUse || {})[g.gid || ''] || {})[me.username] || [], second = def.cls === 'champion' && lvl0 >= 8 && mine0.includes(id);      // level 8 champions: a second play in the same game, at double
    if (mine0.includes(id) && !second) return fail(res, 400, 'You already played that card this game.');
    const T0 = Lv.levelsOf(me, id), cdMs = Lv.coolFor(id, T0) * 60000;
    const now = Date.now(), last = (me.god || second) ? 0 : ((me.cardLast || {})[id] || 0); if (now - last < cdMs) { const m = Math.ceil((cdMs - (now - last)) / 60000); return fail(res, 400, 'You can play that card again in ' + (m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + ' min') + '.'); }
    g.gid = g.gid || (Date.now().toString(36) + crypto.randomBytes(3).toString('hex'));
    r.cardUse = r.cardUse || {}; const used = (r.cardUse[g.gid] = r.cardUse[g.gid] || {}), mine = (used[me.username] = used[me.username] || []);
    if (mine.length >= CARD_GAME_MAX) return fail(res, 400, 'Two cards per game is the limit.');
    const lvl = Lv.lvOfCard(me, id), maxT = Lv.tracksOfId(id).includes('P') ? Lv.targetsOf(id, T0.P) : 1; let targets;
    if (def.target === 'self') targets = [me.username];
    else if (def.target === 'all') targets = others.map(p => p.name);
    else { targets = [...new Set((Array.isArray(b.targets) ? b.targets : [b.target]).map(x => String(x || '')).filter(Boolean))];
      if (!targets.length || targets.length > maxT || targets.some(n => !others.some(p => p.name === n))) return fail(res, 400, maxT > 1 ? 'Pick up to ' + maxT + ' other real players.' : 'Pick another real player.'); }
    mine.push(id); if (!unl) { card.left--; if (card.left <= 0) me.cards = me.cards.filter(c => c !== card); }
    me.cardLast = me.cardLast || {}; me.cardLast[id] = now; cardStatsOf(me).played++;
    const sec = (def.target === 'other' ? Lv.secEach(id, T0.D || 0, targets.length) : (Lv.secOf(id, T0.D || 0) || Lv.kickOf(T0.D || 0))) * (second ? 2 : 1), hit = def.both ? targets.concat([me.username]) : targets;
    r.cardSeq = (r.cardSeq || 0) + 1; r.cardEv = { seq: r.cardSeq, by: me.username, id, lvl, sec, target: targets[0], targets, dbl: second, line: (second ? 'DOUBLE! ' : '') + (second && id === 'apex' ? targets.map(n => '@' + n).join(' and ') + ' finish a WHOLE beer!' : Lv.lineOf(id, me.username, targets, lvl, sec)) };
    const skipN = Lv.tracksOfId(id).includes('S') ? Lv.skipOf(id, T0.S) : (def.skip || 0);
    r.cardPending = { seq: r.cardSeq, by: me.username, id, sec, targets: hit, closed: [], t: now, whole: !!def.whole };
    if (def.whole) { r.effects = r.effects || []; r.effects.push({ seq: r.cardSeq, by: me.username, id, targets, line: r.cardEv.line }); }
    if (skipN && r.kind !== 'poker') { g.skip = g.skip || {}; targets.forEach(n => { g.skip[n] = (g.skip[n] || 0) + skipN; }); }          // the turn is really skipped in the app
    if (def.debt && r.kind === 'deathbox') { r.debt = r.debt || {}; targets.forEach(n => { r.debt[n] = { id, by: me.username }; }); }          // their next wrong guess is repeated
    touch(r); save(); return send(res, 200, { me: meView(me), room: roomView(r, me.username) });
  }
  if (p === '/game/manual' || p === '/game/remove') { var tg = (isCreator(me) && b.as && user(String(b.as))) || me; }
  if (p === '/game/manual') {               // edit the manual beers of one logged game (the only thing a log entry lets you change)
    const e = (tg.glog || []).find(x => x.id === String(b.id)); if (!e) return fail(res, 404, 'Game not found.');
    if (e.kind === 'tower') return fail(res, 400, 'Tipsy Tower has no beer counter.');
    const r2 = v => Math.round(v * 100) / 100, want = r2(Math.max(0, Math.min(200, +b.mb))); if (!isFinite(want)) return fail(res, 400, 'Bad request');
    const rr1 = tg.room && DB.rooms[tg.room], d = bumpManual(tg, e, want - (e.mb || 0), rr1 && rr1.game && rr1.game.gid === e.id ? rr1 : null);
    tg.stats.beers = Math.max(0, r2(tg.stats.beers + d)); if (rr1 && rr1.game && rr1.game.gid === e.id) touch(rr1); save(); return send(res, 200, tg === me ? { me: meView(me) } : { ok: true });
  }
  if (p === '/game/remove') {                 // take one logged game back out of this player's stats
    const i = (tg.glog || []).findIndex(x => x.id === String(b.id)); if (i < 0) return fail(res, 404, 'Game not found.');
    const rm = tg.glog[i], cur = tg.room && DB.rooms[tg.room] && DB.rooms[tg.room].game;
    if (cur && !cur.over && cur.gid === rm.id) return fail(res, 400, 'Finish or leave the game first.');
    const st = tg.stats, r2 = v => Math.round(v * 100) / 100, wasMax = rm.longest >= st.longest;
    st.correct = Math.max(0, st.correct - rm.correct); st.wrong = Math.max(0, st.wrong - rm.wrong); st.count = Math.max(0, st.count - rm.count);
    st.hintGuesses = Math.max(0, (st.hintGuesses || 0) - (rm.hints || 0)); st.gamesFrac = Math.max(0, (st.gamesFrac || 0) - rm.frac);
    if (rm.counted) st.games = Math.max(0, st.games - 1);
    st.beers = Math.max(0, r2(st.beers - rm.beers));
    if (rm.kind === 'golf') { const gs = gst(tg); gs.holes = Math.max(0, gs.holes - (rm.gh || 0)); gs.sum -= (rm.gs || 0); gs.count = Math.max(0, gs.count - rm.count); gs.beers = Math.max(0, r2(gs.beers - rm.beers)); if (rm.counted) gs.games = Math.max(0, gs.games - 1);
      const rest = tg.glog.filter(x => x !== rm && x.kind === 'golf' && x.gl !== null && x.gl !== undefined); gs.low = rest.length ? Math.min(...rest.map(x => x.gl)) : null; gs.high = rest.length ? Math.max(...rest.map(x => x.gx)) : null; if (!gs.holes) { gs.low = null; gs.high = null; gs.sum = 0; } }
    if (rm.kind === 'tower' || rm.kind === 'bus' || rm.kind === 'bump' || rm.kind === 'poker' || rm.kind === 'cross') { const X = gxs(tg)[rm.kind]; X.count = Math.max(0, X.count - (rm.gxc || 0)); X.beers = Math.max(0, r2(X.beers - rm.beers));
      if (rm.kind === 'tower') { X.pulls = Math.max(0, X.pulls - (rm.tp || 0)); X.falls = Math.max(0, X.falls - (rm.tf || 0)); }
      if (rm.kind === 'cross' && rm.cx) { X.h = Math.max(0, X.h - rm.cx.h); X.c = Math.max(0, X.c - rm.cx.c); }
      if (rm.kind === 'bus') X.won = Math.max(0, X.won - (rm.bw || 0));
      if (rm.kind === 'bump') { X.won = Math.max(0, X.won - (rm.bw || 0)); X.h = Math.max(0, X.h - (rm.ph || 0)); X.c = Math.max(0, X.c - (rm.bc || 0)); X.lost = Math.max(0, X.lost - (rm.pl || 0)); }
      if (rm.kind === 'poker' && rm.pk) { X.solo.h = Math.max(0, X.solo.h - rm.pk.sh); X.solo.w = Math.max(0, X.solo.w - rm.pk.sw); X.multi.h = Math.max(0, X.multi.h - rm.pk.mh); X.multi.w = Math.max(0, X.multi.w - rm.pk.mw); } }
    tg.glog.splice(i, 1);
    if (wasMax && rm.kind !== 'golf') st.longest = tg.glog.reduce((m, x) => Math.max(m, x.longest), 0);
    save(); return send(res, 200, tg === me ? { me: meView(me) } : { ok: true });
  }
  if (p === '/stats/reset') { me.stats = blankStats(); me.glog = []; me.golf = blankGolf(); save(); return send(res, 200, { me: meView(me) }); }
  if (p === '/account/delete') {
    if (String(b.confirm || '').trim() !== me.username) return fail(res, 400, 'Type your username exactly to confirm.');
    if (me.room) leaveRoom(me);
    const k = key(me.username); delete DB.users[k];
    Object.values(DB.users).forEach(u => { u.friends = drop(u.friends || [], me.username); });
    Object.keys(DB.tokens).forEach(t => { if (key(DB.tokens[t]) === k) delete DB.tokens[t]; });
    save(); return send(res, 200, {});
  }
  if (p === '/search') {
    const s = (q.get('q') || '').trim().toLowerCase(); if (!s) return send(res, 200, { results: [] });
    const r = Object.values(DB.users).filter(u => u !== me && !u.private && u.username.toLowerCase().includes(s))
      .sort((x, y) => (y.username.toLowerCase().startsWith(s) - x.username.toLowerCase().startsWith(s)) || x.username.localeCompare(y.username)).slice(0, 8).map(x => pub(x, me));
    return send(res, 200, { results: r });
  }

  /* global leaderboard: every public profile that has played (private accounts are never listed) */
  if (p === '/leaderboard') {
    const rows = Object.values(DB.users).filter(u => !u.private && u.stats && ((u.stats.correct + u.stats.wrong) > 0 || (u.golf && u.golf.holes > 0))).map(u => pub(u, me));
    return send(res, 200, { rows, total: rows.length, mePrivate: !!me.private });
  }

  /* friends: one-way list — add someone by username and you can view their stats. No requests, no notifications. */
  if (p === '/friend/add' || p === '/friend/remove') {
    const t = user(b.u); if (!t || t === me || (t.private && p === '/friend/add' && !has(me.friends, t.username))) return fail(res, 404, 'No such user');
    if (p === '/friend/add') { if (!has(me.friends, t.username)) me.friends.push(t.username); }
    else me.friends = drop(me.friends, t.username);
    save(); return send(res, 200, { me: meView(me) });
  }

  /* rooms */
  if (p === '/room/create') {
    if (me.room) leaveRoom(me);
    const kind = ['golf', 'tower', 'bus', 'bump', 'poker', 'cross', 'kings'].includes(b.kind) ? b.kind : 'deathbox';
    if (GAME_LOCK[kind] && !gamesOwned(me).includes(kind)) return fail(res, 403, 'That game is locked. Unlock it with gems or the premium pass.');
    const code = genCode(), r = { code, v: 1, kind, host: me.username, opts: kind === 'bus' || kind === 'bump' || kind === 'cross' || kind === 'kings' ? { countSec: 0.75 } : kind === 'poker' ? { bet: 3, countSec: 0.75 } : kind === 'tower' ? { countSec: 0.75, custom: ['', '', '', '', ''] } : kind === 'golf' ? { holes: 9, countSec: 0.75 } : { reshuffle: true, hints: false, countSec: 0.75 }, game: null, touched: Date.now(), notice: null,
      players: [{ id: uid(), name: me.username }] };
    if (me.dryDefault && kind !== 'bus') r.opts.noDrink = true;
    DB.rooms[code] = r; me.room = code; deckFill(r, me); save(); return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/join') {
    const code = String(b.code || '').toUpperCase().trim(), r = DB.rooms[code];
    if (!r) return fail(res, 404, 'No room with code ' + code + '. Check the code and try again.');
    if (seatOf(r, me)) { me.room = code; return send(res, 200, { room: roomView(r, me.username) }); }
    if (r.game) return fail(res, 409, 'That game has already started.');
    if (r.players.length >= seatsMax(r)) return fail(res, 409, r.kind === 'bus' || r.kind === 'bump' ? 'This is a solo game.' : 'That room is full.');
    if (me.room) leaveRoom(me);
    r.players.push({ id: uid(), name: me.username }); me.room = code; deckFill(r, me); touch(r);
    return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/leave') { if (me.room) leaveRoom(me); return send(res, 200, {}); }

  const r = me.room && DB.rooms[me.room];
  if (!r) { if (p.startsWith('/room')) { const note = me.notice; me.notice = null; if (note) save(); return fail(res, 404, note || 'gone'); } return fail(res, 404, 'Not found'); }
  if (p === '/room') {
    pruneCard(r); if (r.game && r.tokenOn && r.tokenOn[me.username]) syncBoost(me);
    const OV = objView(me), on = OV.weeks.reduce((a, w) => a + w.items.filter(i => i.cur >= i.target).length, 0) + OV.daily.items.filter(i => i.cur >= i.target).length + OV.season.games.reduce((a, g) => a + g.items.filter(i => i.cur >= i.target).length, 0);
    if (+q.get('v') === r.v) return send(res, 200, { same: true, on });
    return send(res, 200, { room: roomView(r, me.username), on });
  }
  const host = () => r.host === me.username;
  pruneCard(r); if (r.cardPending && ['/room/guess', '/room/keep', '/room/countdone', '/room/cross', '/room/poker', '/room/bus', '/room/bump', '/room/tower', '/room/golf', '/room/start', '/room/again'].includes(p)) return fail(res, 423, 'Waiting for a card penalty to finish.');
  if (p === '/room/loadout') {              // pick up to 3 cards to bring into this room's game (lobby only)
    if (r.game && !r.game.over) return fail(res, 400, 'Pick your cards before the game starts.');
    const ids = [...new Set((Array.isArray(b.cards) ? b.cards : []).map(x => String(x || '')))].slice(0, DECK_MAX);
    Lv.syncCards(me, realLv(me)); if (ids.some(id => !(me.cards || []).some(c => c.id === id && c.left > 0))) return fail(res, 400, 'You don’t have one of those cards.');
    { const le = lineupErr(ids); if (le) return fail(res, 400, le); }
    r.loadout = r.loadout || {}; r.loadout[me.username] = ids;
    const tk = +b.token || 0; r.tokenOn = r.tokenOn || {};
    if (tk) { if (!tokenAts.some(at => lvMult(at) === tk && realLv(me) >= at && hasPremium(me))) return fail(res, 400, 'Tokens are part of the premium pass.'); r.tokenOn[me.username] = tk; } else delete r.tokenOn[me.username]; touch(r); save(); return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/emote') {
    const id = String(b.id || ''); if (!emoteOwned(me, id)) return fail(res, 400, 'You don’t have that emote yet.');
    const now = Date.now(); if (now - (me.emoAt || 0) < 2500) return fail(res, 429, 'Easy, one emote at a time.'); me.emoAt = now;
    r.emo = (r.emo || []).slice(-7); r.emo.push({ seq: ((r.emo[r.emo.length - 1] || {}).seq || 0) + 1, from: me.username, id, ts: now }); touch(r); return send(res, 200, { ok: true });
  }
  if (p === '/room/opts') {
    if (!host() || r.game) return fail(res, 403, 'Only the host can change rules before the game starts.');
    if (r.kind === 'deathbox') { if (typeof b.reshuffle === 'boolean') r.opts.reshuffle = b.reshuffle; if (typeof b.hints === 'boolean') r.opts.hints = b.hints; }
    else if (r.kind === 'golf' && b.holes !== undefined) r.opts.holes = Golf.clampHoles(b.holes);
    if (r.kind === 'tower' && Array.isArray(b.custom)) r.opts.custom = b.custom.slice(0, Tower.MAXC).map(Tower.cleanText);
    if (r.kind === 'poker' && b.bet !== undefined) r.opts.bet = Poker.clampBet(b.bet);
    if (typeof b.noDrink === 'boolean') { r.opts.noDrink = b.noDrink; if (!b.noDrink && r.kind !== 'golf') r.players = r.players.filter(p => !p.bot); }
    if (b.countSec !== undefined) r.opts.countSec = Engine.clampSec(b.countSec);
    touch(r); return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/addseat') {
    if (!host() || r.game || r.players.length >= seatsMax(r)) return fail(res, 400, 'Can’t add a seat');
    const n = r.players.length + 1; r.players.push({ id: uid(), name: 'Test' + n, test: true }); touch(r); return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/bots') {
    const ok = r.kind === 'golf' || ((r.kind === 'poker' || r.kind === 'tower') && r.opts.noDrink);
    if (!host() || r.game || !ok) return fail(res, 400, 'Robots can’t join this game right now.');
    const want = Math.max(0, Math.min(3, Math.round(+b.n) || 0)), humans = r.players.filter(p => !p.bot);
    const n = Math.min(want, seatsMax(r) - humans.length), keep = r.players.filter(p => !p.bot);
    const bots = Bots.NAMES.slice(0, Math.max(0, n)).map(nm => ({ id: uid(), name: nm, test: true, bot: true }));
    r.players = keep.concat(bots); touch(r); return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/rmseat') {
    if (!host() || r.game) return fail(res, 400, 'Can’t remove');
    r.players = r.players.filter(s => !(s.id === b.id && s.test)); touch(r); return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/start') {
    if (!host() || r.game) return fail(res, 403, 'Only the host can start the game.');
    r.players.forEach(pl => { const x = !pl.bot && user(pl.name); if (x) syncBoost(x); });
    r.effects = []; r.debt = {};
    r.game = (r.kind === 'kings' ? Kings : r.kind === 'cross' ? Cross : r.kind === 'poker' ? Poker : r.kind === 'bus' ? Bus : r.kind === 'bump' ? Bump : r.kind === 'tower' ? Tower : r.kind === 'golf' ? Golf : Engine).create(r.players.map(s => ({ id: s.id, name: s.name })), r.opts);
    r.game.solo = r.kind === 'kings' || r.kind === 'tower' || r.kind === 'bus' || r.kind === 'bump' || r.kind === 'poker' || r.kind === 'cross' || r.players.length < 2; /* Tower and Bus never touch stats */   /* Tipsy Tower never touches anyone's stats */ r.game.credited = 0; r.game.evSeq = 0; touch(r); return send(res, 200, { room: roomView(r, me.username) });
  }
  if (p === '/room/again') { if (!host()) return fail(res, 403, 'Only the host can do that.'); if (g && g.kind === 'kings' && g.over && g.cracked && !g.finished && !(r.opts && r.opts.noDrink)) return fail(res, 400, 'The loser has to finish their beer first.'); r.players.forEach(pl => { const x = !pl.bot && user(pl.name); if (x) syncBoost(x); }); r.game = null; r.effects = []; r.debt = {}; r.cardPending = null; touch(r); return send(res, 200, { room: roomView(r, me.username) }); }

  const g = r.game;
  if (p === '/room/kings') {
    if (!g || g.kind !== 'kings') return fail(res, 400, 'Not a Kings Cup game.');
    const op = String(b.op || ''), seatK = n => r.players.find(s => s.name === n), actorK = g.players[g.turn];
    const may = n => { const st = seatK(n); return !!st && (n === me.username || (st.test && host())); };
    let ev = { kind: 'error' };
    if (['draw', 'ok', 'pick'].includes(op)) { if (!actorK || !may(actorK.name)) return fail(res, 403, 'Not your turn.');
      ev = op === 'draw' ? Kings.draw(g, actorK.name, b.i) : op === 'ok' ? Kings.ok(g, actorK.name, b.rule) : Kings.pick(g, actorK.name, b.names); }
    else if (op === 'countdone') { const nm = String(b.name || me.username); if (!may(nm)) return fail(res, 403, 'Not yours to finish.'); ev = Kings.countDone(g, nm); }
    else if (op === 'finished') { if (!g.over || !g.cracked || g.finished || !may(g.cracked.name)) return fail(res, 403, 'Only the loser can confirm that.'); g.finished = true; ev = { kind: 'finished' }; }
    if (ev.kind === 'error') return fail(res, 400, 'That move isn\'t allowed right now.');
    if (op === 'draw' && g.cur) { const u0 = realUser(r, actorK.name); if (u0) { const e0 = entry(u0, r); e0.kd++; if (g.cur.r === 12) e0.kk++; } }          // objectives only; King's Cup never touches beer estimates
    if (g.over && !g.kcounted) { g.kcounted = true; r.players.forEach(pl => { const u0 = !pl.test && user(pl.name); if (u0) entry(u0, r).counted = true; }); }
    g.evSeq = (g.evSeq || 0) + 1; touch(r); return send(res, 200, { room: roomView(r, me.username), ev: { kind: ev.kind } });
  }
  if (p === '/room/cross') {
    if (!g || g.kind !== 'cross') return fail(res, 400, 'Not a Death Cross game.');
    const op = String(b.op || ''), seatX = n => r.players.find(s => s.name === n), actorX = g.players[g.turn];
    const may = n => { const st = seatX(n); return !!st && (n === me.username || (st.test && host())); };
    let ev = { kind: 'error' };
    if (['guess', 'color', 'pass'].includes(op)) { if (!actorX || !may(actorX.name)) return fail(res, 403, 'Not your turn.');
      ev = op === 'guess' ? Cross.guess(g, String(b.pile || ''), String(b.dir || '')) : op === 'color' ? Cross.color(g, String(b.color || '')) : Cross.pass(g); }
    else if (op === 'countdone') { const nm = String(b.name || me.username); if (!may(nm)) return fail(res, 403, 'Not yours to finish.'); const cn = g.pending && g.pending.n; ev = Cross.countDone(g, nm); if (ev.kind === 'counted' && cn) gxCount(r, nm, 'cross', cn, g.opts.countSec); }
    if (ev.kind === 'error') return fail(res, 400, 'That move isn\'t allowed right now.');
    if ((ev.kind === 'guess' || ev.kind === 'color') && keepStats(r, 'cross')) { const u = realUser(r, actorX.name); if (u) { const X = gxs(u).cross, en = entry(u, r); en.cx = en.cx || { h: 0, c: 0 }; X.h++; en.cx.h++; if (ev.ok) { X.c++; en.cx.c++; } } }
    if (ev.kind === 'counted' && b.name) { /* counts credited below */ }
    const out = evOf(g, ev, actorX.name);
    touch(r); return send(res, 200, { room: roomView(r, me.username), ev: out });
  }
  if (p === '/room/poker') {
    if (!g || g.kind !== 'poker') return fail(res, 400, 'Not a Poker game.');
    const op = String(b.op || ''), seatP = n => r.players.find(s => s.name === n), actorP = g.players[g.turn];
    const may = n => { const st = seatP(n); return !!st && (n === me.username || (st.test && !st.bot && host())); };
    let ev = { kind: 'error' };
    if (op === 'decide') { if (!actorP || !may(actorP.name)) return fail(res, 403, 'Not your turn.'); ev = Poker.decide(g, actorP.name, String(b.choice || ''));
      if (ev.kind !== 'error' && g.res && g.credHand !== g.hand) pokerCredit(r); }
    else if (op === 'countdone') { const nm = String(b.name || me.username); if (!may(nm)) return fail(res, 403, 'Not yours to finish.'); const pi = g.pending.find(x => x.name === nm); ev = Poker.countDone(g, nm); if (ev.kind === 'counted' && pi) gxCount(r, nm, 'poker', pi.n, g.opts.countSec); }
    else if (op === 'next') { if (!host()) return fail(res, 403, 'Only the host can deal.'); ev = Poker.next(g); }
    else if (op === 'end') { if (!host()) return fail(res, 403, 'Only the host can end the game.'); ev = Poker.end(g); }
    if (ev.kind === 'error') return fail(res, 400, 'That move isn\'t allowed right now.');
    const out = evOf(g, ev, me.username);
    touch(r); return send(res, 200, { room: roomView(r, me.username), ev: out });
  }
  if (p === '/room/bump') {
    if (!g || g.kind !== 'bump') return fail(res, 400, 'Not a Speed Bump game.');
    const op = String(b.op || ''), seatB = n => r.players.find(s => s.name === n), actorB = g.players[g.turn];
    const may = n => { const st = seatB(n); return !!st && (n === me.username || (st.test && host())); };
    let ev = { kind: 'error' };
    if (op === 'guess') {
      if (!actorB || !may(actorB.name)) return fail(res, 403, 'Not your turn.'); ev = Bump.guess(g, String(b.guess || ''));
      const u0 = realUser(r, actorB.name);
      if (u0 && ev.kind === 'bump' && ev.card) { const e0 = entry(u0, r), X = gxs(u0).bump; e0.ph++; X.h++; if (ev.ok) { e0.bc++; X.c++; }
        if (ev.finished) { e0.bw++; X.won++; e0.pcards = ev.cardsUsed; if (!X.best || ev.cardsUsed < X.best) X.best = ev.cardsUsed; } }
      if (u0 && ev.lost) { entry(u0, r).pl++; gxs(u0).bump.lost++; }
    }
    else if (op === 'flip') { if (!actorB || !may(actorB.name)) return fail(res, 403, 'Not your turn.'); ev = Bump.flip(g, actorB.name); }
    else if (op === 'countdone') {
      const nm = String(b.name || me.username); if (!may(nm)) return fail(res, 403, 'Not yours to finish.'); const pn = g.pending && g.pending.n; ev = Bump.countDone(g, nm); if (ev.kind === 'counted') gxCount(r, nm, 'bump', pn, g.opts.countSec);
      if (ev.kind === 'counted' && g.over && !g.won) { const u0 = realUser(r, nm); if (u0) { entry(u0, r).pl++; gxs(u0).bump.lost++; } }
    }
    if (ev.kind === 'error') return fail(res, 400, 'That move isn\'t allowed right now.');
    const out = evOf(g, ev, actorB.name); for (const k of ['ok', 'card', 'stage', 'finished', 'ride', 'drinks', 'bump', 'lost', 'from', 'to', 'cardsUsed', 'flip', 'landedBump']) if (ev[k] !== undefined) out[k] = ev[k];
    touch(r); return send(res, 200, { room: roomView(r, me.username), ev: out });
  }
  if (p === '/room/bus') {
    if (!g || g.kind !== 'bus') return fail(res, 400, 'Not a Ride the Bus game.');
    const op = String(b.op || ''), seatB = n => r.players.find(s => s.name === n), actorB = g.players[g.turn];
    const may = n => { const st = seatB(n); return !!st && (n === me.username || (st.test && host())); };
    let ev = { kind: 'error' };
    if (op === 'guess') { if (!actorB || !may(actorB.name)) return fail(res, 403, 'Not your turn.'); ev = Bus.guess(g, String(b.guess || '')); if (ev.ok) { const u0 = realUser(r, actorB.name); if (u0) entry(u0, r).bc++; } if (ev.finished) { const u = realUser(r, actorB.name); if (u) { gxs(u).bus.won++; entry(u, r).bw++; } } }
    else if (op === 'countdone') { const nm = String(b.name || me.username); if (!may(nm)) return fail(res, 403, 'Not yours to finish.'); const pn = g.pending && g.pending.n; ev = Bus.countDone(g, nm); if (ev.kind === 'counted') gxCount(r, nm, 'bus', pn, g.opts.countSec); }
    if (ev.kind === 'error') return fail(res, 400, 'That move isn\'t allowed right now.');
    const out = evOf(g, ev, actorB.name); for (const k of ['ok', 'card', 'stage', 'finished', 'ride', 'drinks']) if (ev[k] !== undefined) out[k] = ev[k];
    touch(r); return send(res, 200, { room: roomView(r, me.username), ev: out });
  }
  if (p === '/room/tower') {
    if (!g || g.kind !== 'tower') return fail(res, 400, 'Not a Tipsy Tower game.');
    const op = String(b.op || ''), seatT = n => r.players.find(s => s.name === n), actorT = g.players[g.turn];
    const may = n => { const st = seatT(n); return !!st && (n === me.username || (st.test && host())); };
    let ev = { kind: 'error' };
    if (['select', 'pulled', 'collapse', 'pose'].includes(op)) {
      if (!may(actorT.name)) return fail(res, 403, 'Not your turn.');
      ev = op === 'select' ? Tower.select(g, b.id === null ? null : +b.id) : op === 'pose' ? Tower.pose(g, b.poses) : op === 'pulled' ? Tower.pulled(g, +b.id, b.poses) : Tower.collapse(g, b.poses);
      if (ev.kind !== 'error' && (op === 'pulled' || op === 'collapse')) { const u = realUser(r, actorT.name); if (u && keepStats(r, 'tower')) { const t = gxs(u).tower, en = entry(u, r); t.pulls++; en.tp++; if (op === 'collapse') { t.falls++; en.tf++; } } }
    } else if (op === 'give') { if (!g.fx || !may(g.fx.puller)) return fail(res, 403, 'Not yours to give.'); ev = Tower.give(g, String(b.name || '')); }
    else if (op === 'write') { if (!g.fx || !may(g.fx.puller)) return fail(res, 403, 'Not yours to write.'); ev = Tower.write(g, b.text); if (ev.kind === 'written') r.opts.custom = g.custom.slice(); }
    else if (op === 'ack') { if (!g.fx || !may(g.fx.puller)) return fail(res, 403, 'Not yours.'); ev = Tower.ack(g); }
    else if (op === 'countdone') {
      const nm = String(b.name || me.username); if (!may(nm)) return fail(res, 403, 'Not yours to finish.');
      ev = g.over ? (g.loser && g.loser.name === nm ? Tower.loserDone(g) : { kind: 'error' }) : Tower.countDone(g, nm);
    }
    if (ev.kind === 'error') return fail(res, 400, 'That move isn\'t allowed right now.');
    if (g.over && !g.counted && g.players.length >= 2) {      // a finished multiplayer Tipsy Tower game counts toward badges
      g.counted = true; r.players.filter(p => !p.test).map(p => user(p.name)).filter(Boolean).forEach(u => { u.stats.games++; entry(u, r).counted = true; }); }
    const out = evOf(g, ev, actorT.name); if (ev.text) out.text = ev.text; if (ev.block !== undefined) out.block = ev.block; if (ev.loser) out.loser = ev.loser;
    touch(r); return send(res, 200, { room: roomView(r, me.username), ev: out });
  }
  if (p === '/room/golf') {
    if (!g || g.kind !== 'golf') return fail(res, 400, 'Not a golf game.');
    const op = String(b.op || ''), actor = g.players[g.turn], seatOf2 = n => r.players.find(s => s.name === n);
    if (op === 'peek') { const c = Golf.peek(g, me.username); return send(res, 200, { cards: c }); }
    let ev = { kind: 'error' };
    if (['draw', 'swap', 'discard', 'knock'].includes(op)) {
      if (!canAct(r, me)) return fail(res, 403, 'Not your turn.');
      ev = op === 'draw' ? Golf.draw(g, b.from) : op === 'swap' ? Golf.swap(g, +b.idx) : op === 'discard' ? Golf.discard(g) : Golf.knock(g);
    } else if (op === 'countdone') {
      const nm = String(b.name || me.username), seat = seatOf2(nm);
      if (!seat || !(nm === me.username || (seat.test && !seat.bot && host()))) return fail(res, 403, 'Not yours to finish.');
      ev = Golf.countDone(g, nm);
    } else if (op === 'next') { if (!host()) return fail(res, 403, 'Only the host moves on.'); ev = Golf.advance(g); }
    else if (op === 'rule') {
      const pk = g.picker, seat = seatOf2(pk);
      if (g.phase !== 'rule' || !(pk === me.username || (seat && seat.test && !seat.bot && host()))) return fail(res, 403, 'Not your pick.');
      ev = Golf.setRule(g, b.id ? String(b.id) : null);
    }
    if (ev.kind === 'error') return fail(res, 400, 'That move isn\'t allowed right now.');
    const out = evOf(g, ev, op === 'countdone' ? String(b.name || me.username) : actor.name);
    if (ev.kind === 'hole' || ev.kind === 'over') golfCredit(r); else creditProgress(r);
    touch(r); return send(res, 200, { room: roomView(r, me.username), ev: out, stats: me.stats });
  }
  if (p === '/room/guess') {
    if (!g || !canAct(r, me)) return fail(res, 403, 'Not your turn.');
    const actor = g.players[g.turn], au = user(actor.name), seat = r.players.find(s => s.id === actor.id), hinted = g.opts.hints && g.deck.length > 0;
    const ev = Engine.guess(g, +b.slotId, b.dir);
    if (ev.kind === 'error') return fail(res, 400, 'Invalid guess');
    if (hinted && ev.kind !== 'shrink' && ev.kind !== 'over') actor.hints++;
    if (ev.kind === 'wrong' && r.debt && r.debt[actor.name]) {         // Double Trouble / Spotlight: the same count again, as a timed popup for the player who owes it
      const d = r.debt[actor.name]; delete r.debt[actor.name]; const secs = Math.max(1, Math.round(ev.n * (g.opts.countSec || 0.75)));
      r.cardSeq = (r.cardSeq || 0) + 1; r.cardEv = { seq: r.cardSeq, by: d.by, id: d.id, lvl: 0, sec: secs, target: actor.name, targets: [actor.name], line: '@' + actor.name + ' owes it twice! Same count again: ' + secs + ' seconds.' };
      r.cardPending = { seq: r.cardSeq, by: d.by, id: d.id, sec: secs, targets: [actor.name], closed: [], t: Date.now() };
    }
    if (!g.solo && au && !(seat && seat.test)) {
      const en = entry(au, r);
      if (hinted && (ev.kind === 'correct' || ev.kind === 'wrong')) { au.stats.hintGuesses++; en.hints++; }
      if (ev.kind === 'correct') { au.stats.correct++; en.correct++; au.stats.longest = Math.max(au.stats.longest, ev.run || ev.streak); en.longest = Math.max(en.longest, ev.run || ev.streak); }
      if (ev.kind === 'wrong') { const q = (ev.eq !== undefined ? ev.eq : ev.n); au.stats.wrong++; en.wrong++; if (!(r.opts && r.opts.noDrink)) { au.stats.count += q; en.count += q; } }
    }
    creditProgress(r); const out = evOf(g, ev, actor.name); touch(r);
    return send(res, 200, { room: roomView(r, me.username), ev: out, stats: me.stats });
  }
  if (p === '/room/keep') {
    if (!g || g.phase !== 'keep' || !canAct(r, me)) return fail(res, 403, 'Not your choice to make.');
    const actor = g.players[g.turn]; const ev = Engine.keep(g, Array.isArray(b.ids) ? b.ids : []);
    if (ev.kind === 'error') return fail(res, 400, 'Pick exactly ' + g.keepN + ' pile' + (g.keepN === 1 ? '' : 's') + '.');
    creditProgress(r); const out = evOf(g, ev, actor.name); touch(r);
    return send(res, 200, { room: roomView(r, me.username), ev: out, stats: me.stats });
  }
  if (p === '/room/countdone') {
    if (!g || g.phase !== 'count' || !canAct(r, me)) return fail(res, 403, 'Nothing to resolve.');
    const actor = g.players[g.turn]; const ev = Engine.resolveCount(g); creditProgress(r); const out = evOf(g, ev, actor.name); touch(r);
    return send(res, 200, { room: roomView(r, me.username), ev: out, stats: me.stats });
  }
  return fail(res, 404, 'Not found');
}

/* ---------- static + boot ---------- */
const PUB = path.join(__dirname, 'public'), gzCache = {}, zlib = require('zlib');
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/health') return send(res, 200, { ok: true, storage: STORE, persistent: REMOTE, users: Object.keys(DB.users).length, rooms: Object.keys(DB.rooms).length });
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const f = path.join(PUB, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
    const big = path.extname(f) === '.js' && fs.statSync(f).size > 200000, hdr = { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control': big ? 'public, max-age=3600' : 'no-cache' };
    if (big && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {          // the 3D bundle is ~5 MB raw: send it gzipped, compressed once and kept in memory
      const st = fs.statSync(f); let c = gzCache[f]; if (!c || c.m !== st.mtimeMs) c = gzCache[f] = { m: st.mtimeMs, b: zlib.gzipSync(fs.readFileSync(f), { level: 9 }) };
      res.writeHead(200, Object.assign(hdr, { 'Content-Encoding': 'gzip', 'Content-Length': c.b.length, Vary: 'Accept-Encoding' })); return res.end(c.b);
    }
    res.writeHead(200, hdr);
    fs.createReadStream(f).pipe(res);
  } catch (e) { console.error(e); if (!res.headersSent) fail(res, 500, 'Server error'); }
});
setInterval(() => { if (seasonNow() > 1) Object.values(DB.users).forEach(seasonRoll); }, 60e3);
setInterval(() => { const cut = Date.now() - 12 * 3600e3; Object.values(DB.rooms).forEach(r => { if ((r.touched || 0) < cut) deleteRoom(r.code); }); }, 600000).unref();
load().then(() => {
  try { Object.values(DB.users).forEach(u => { rankGemReset(u); henryPlus1(u); bottleReset1(u); }); save(); } catch (e) { console.error('reset failed:', e.message); }
  if (!DB.flags) DB.flags = {};
  Object.values(DB.users).forEach(u => { u.private = false; });                 // every profile is public now
  if (!DB.flags.purgedDb) {                                   // one-time clean-up of the @db… accounts
    const gone = Object.values(DB.users).filter(u => /^db/i.test(u.username) && !isCreator(u)); gone.forEach(deleteUser); DB.flags.purgedDb = true; save(); console.log('removed ' + gone.length + ' @db… accounts');
  }
  Object.values(DB.rooms).forEach(botSched); return server.listen(PORT, () => console.log('Bargo server on :' + PORT + (REMOTE ? ' (' + STORE + ' storage)' : ' (file storage: ' + DATA_DIR + ')'))); });
