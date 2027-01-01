'use strict';
const RL = {2:'2',3:'3',4:'4',5:'5',6:'6',7:'7',8:'8',9:'9',10:'10',11:'J',12:'Q',13:'K',14:'A'};
const SIZES = [9, 4, 1];             // box sizes when "Reshuffle on Shrink" is ON: 3x3 -> 2x2 -> 1x1 (the player up picks which piles stay)
const MIN_GUESSES = 3;

function makeDeck(){ const d=[]; for(const s of 'SHDC') for(let r=2;r<=14;r++) d.push({r,s}); return d; }
function shuffle(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }

const Engine = {
  create(players, opts){
    const deck = shuffle(makeDeck());
    const piles = [];
    for(let i=0;i<9;i++) piles.push({id:i, cards:[deck.pop()]});
    const s = {
      deck, discard:[], piles, nextId:9,
      players: players.map(p=>({id:p.id, name:p.name, me:!!p.me, count:0, nums:0, correct:0, wrong:0, longest:0, hints:0, run:0})),
      turn:0, streak:0, phase:'guess', pending:null, over:false,
      opts:{ reshuffle: !opts || opts.reshuffle !== false, hints: !!(opts && opts.hints), countSec: Engine.clampSec(opts && opts.countSec) }
    };
    s.total = Engine.remaining(s); s.rem = s.total; s.keepN = 0;
    return s;
  },
  // Seconds per number in the penalty count: 0.3 – 2.0, standard 0.75. 1 beer = 40 s of counting.
  clampSec(v){ v=+v; if(!isFinite(v)||v<=0) return 0.75; return Math.round(Math.max(0.3,Math.min(2,v))*20)/20; },
  minToPass(s){ return Math.min(MIN_GUESSES, s.piles.length); },
  // Next player who is still in the game (players who left keep their seat and stats but are skipped).
  nextTurn(s){ const n=s.players.length; for(let i=1;i<=n;i++){ const j=(s.turn+i)%n; if(!s.players[j].left && !Engine.sk(s,j)){ s.turn=j; return; } } },
  sk(g,j){ const m=g.skip, p=g.players[j]; if(m && m[p.name]>0){ m[p.name]--; (g.skipLog=g.skipLog||[]).push(p.name); return true; } return false; },
  canPass(s){ return !s.over && s.phase==='guess' && s.streak >= Engine.minToPass(s); },
  // Cards (draws) still needed before the game can end. Drives "cards left to finish"
  // and the fractional-game credit on profiles. Monotonic: only ever goes down.
  remaining(s){
    if(s.over) return 0;
    let r = s.deck.length;
    if(s.opts.reshuffle){ let k=s.piles.length; for(let to=Engine.nextSize(k); to>0; to=Engine.nextSize(to)){ r += Math.round(52*(k-to)/k); k=to; } }   // estimate: the shuffled-away piles become the next deck
    else r += s.piles.length;
    return s.rem!=null ? Math.min(r, s.rem) : r;                    // never goes up
  },
  shuffleIds(a){ return shuffle(a.slice()); },
  _sync(s){ s.rem = Engine.remaining(s); },
  progress(s){ if(s.over) return 1; const t = s.total || Engine.remaining(s); return Math.max(0, Math.min(1, 1 - Engine.remaining(s)/t)); },
  nextSize(n){ const x = SIZES.find(v=>v<n); return x===undefined ? 0 : x; },

  // Probability for the next draw vs the top card of a pile. Uses ONLY public info:
  // the composition of the draw deck (every other card has been seen face-up).
  hint(s, slotId){
    const pile = s.piles.find(p=>p.id===slotId);
    if(!pile || s.deck.length===0) return null;
    const top = pile.cards[pile.cards.length-1];
    let hi=0, lo=0, tie=0;
    for(const c of s.deck){ if(c.r>top.r) hi++; else if(c.r<top.r) lo++; else tie++; }
    const n = s.deck.length;
    return { higher:hi/n*100, lower:lo/n*100, tie:tie/n*100, n, top };
  },

  _rebuild(s, size){
    const pool = shuffle([...s.deck, ...s.discard, ...s.piles.flatMap(p=>p.cards)]);
    s.piles = [];
    for(let i=0;i<size;i++) s.piles.push({id:s.nextId++, cards:[pool.pop()]});
    s.deck = pool; s.discard = [];
  },
  _end(s){ s.over = true; s.phase = 'over'; return {kind:'over'}; },

  // Deck is empty and a card is needed -> the box shrinks.
  _shrinkOnGuess(s, pile){
    const from = s.piles.length;
    if(s.opts.reshuffle){
      const to = Engine.nextSize(from);
      if(!to) return Engine._end(s);
      Engine._rebuild(s, to);
      return {kind:'shrink', from, to};
    }
    if(from <= 1) return Engine._end(s);
    s.discard.push(...pile.cards);
    s.piles.splice(s.piles.indexOf(pile),1);
    return {kind:'shrink', from, to:from-1};
  },

  // After a card is drawn: if the deck just ran out (Reshuffle ON) the player who is up must choose which piles stay.
  _afterDraw(s, out){
    if(!s.opts.reshuffle || s.over || s.deck.length>0) return out;
    if(s.piles.length<=1){ Engine._end(s); out.over = true; }
    else { s.phase = 'keep'; s.keepN = Engine.nextSize(s.piles.length); out.keep = true; }
    return out;
  },
  // The player up chooses which piles stay (with their cards). Every other pile's cards are shuffled into the new draw deck.
  keep(s, ids){
    if(s.over || s.phase!=='keep') return {kind:'error'};
    ids = [...new Set((ids||[]).map(Number))];
    if(ids.length!==s.keepN || !ids.every(id=>s.piles.some(p=>p.id===id))) return {kind:'error'};
    const kept = s.piles.filter(p=>ids.includes(p.id)), gone = s.piles.filter(p=>!ids.includes(p.id));
    const from = s.piles.length;
    s.deck = shuffle(gone.flatMap(p=>p.cards)); s.discard = []; s.piles = kept;
    s.phase = 'guess'; s.keepN = 0;
    const out = {kind:'keep', kept:ids, from, piles:kept.length, deck:s.deck.length};
    if(s.streak >= Engine.minToPass(s)){ out.passed = true; s.streak = 0; Engine.nextTurn(s); out.to = s.players[s.turn].name; }
    Engine._sync(s); return out;
  },

  guess(s, slotId, dir){
    const o = Engine._guess(s, slotId, dir); if(o.kind!=='error') Engine._sync(s); return o;
  },
  _guess(s, slotId, dir){
    if(s.over || s.phase!=='guess') return {kind:'error'};
    if(dir!=='higher' && dir!=='lower') return {kind:'error'};
    const pile = s.piles.find(p=>p.id===slotId);
    if(!pile) return {kind:'error'};
    if(s.deck.length===0){ if(s.opts.reshuffle) return {kind:'error'}; return Engine._shrinkOnGuess(s, pile); }
    const actor = s.players[s.turn];
    const top = pile.cards[pile.cards.length-1];
    const card = s.deck.pop();
    pile.cards.push(card);
    const ok = dir==='higher' ? card.r>top.r : card.r<top.r;   // tie => loss (double count)
    if(ok){
      s.streak++; actor.correct++; actor.run = (actor.run||0)+1; actor.longest = Math.max(actor.longest, actor.run);   // best streak carries across turns; only a wrong guess ends it
      const out = {kind:'correct', slotId, card, top, streak:s.streak, run:actor.run};
      if(s.streak >= Engine.minToPass(s)){            // required streak reached: the turn passes automatically
        out.passed = true; s.streak = 0; Engine.nextTurn(s); out.to = s.players[s.turn].name;
      }
      return Engine._afterDraw(s, out);
    }
    const size = pile.cards.length, tie = card.r===top.r;
    const n = tie ? size*2 : size;                 // a tie is a loss AND doubles the count
    const eq = Math.round(n*((s.opts.countSec||0.75)/0.75)*1000)/1000;   // counts normalised to the standard 0.75 s pace, so beers = eq/(50/0.75) whatever the speed
    actor.wrong++; actor.count += eq; actor.nums = (actor.nums||0) + n; s.streak = 0; actor.run = 0;
    s.phase = 'count'; s.pending = {slotId, n, size, tie};
    return {kind:'wrong', slotId, card, top, n, size, tie, eq};
  },

  // Called after the count has finished playing. The pile is NOT cleared: piles keep growing
  // until the draw deck is empty, and only then does the box shrink (see _shrinkOnGuess).
  resolveCount(s){
    s.pending = null; s.phase = 'guess'; s.streak = 0;
    const out = Engine._afterDraw(s, {kind:'kept'}); Engine._sync(s); return out;
  },

  pass(s){
    if(!Engine.canPass(s)) return {kind:'error'};
    s.streak = 0; Engine.nextTurn(s);
    return {kind:'pass', to:s.players[s.turn]};
  }
};
if(typeof module!=='undefined') module.exports = {Engine, makeDeck, shuffle, RL};
