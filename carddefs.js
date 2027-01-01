'use strict';
/* Every card in the game. cls: common (light) < uncommon < rare < epic < legendary (hardest blows) < champion (level 8, twice a game).
   sec = the LEVEL 1 count in real seconds of drinking (it grows with upgrades). {s} in a text is replaced by the count at the holder's level.
   beer: 'half' = half a beer (honor system, no timer).  whole: effect lasts the whole game.  def: defensive, played when a card hits you.
   skip: turns the victim sits out.  debt: their next wrong guess is repeated (Deathbox).  refund: the card comes back if it gets blocked.  ic: icon key for the client. */
const D = (cls, id, name, sec, text, x) => Object.assign({ id, name, cls, target: 'other', sec, text }, x || {});
const DEFS = [
  /* ---- COMMON: light blows, 2 to 5 seconds at level 1 ---- */
  D('common', 'nibble', 'Nibble', 3, 'Pick a player to drink for {s} seconds.', { ic: 'drop' }),
  D('common', 'dabs', 'Two Sips', 4, 'Pick a player to drink for {s} seconds.', { ic: 'drops' }),
  D('common', 'cheers', 'Cheers', 3, 'You and a player both drink for {s} seconds.', { tr: ['C', 'U', 'D'], both: 1, ic: 'cheers' }),
  D('common', 'lefty', 'Lefty', 4, 'Pick a player to drink {s} seconds with their off hand.', { ic: 'hand' }),
  D('common', 'toast', 'Toast', 4, 'Pick a player to give a toast, then drink for {s} seconds.', { ic: 'glass' }),
  D('common', 'hush', 'Hush', 5, 'Pick a player who can’t talk until their next turn, or they drink for {s} seconds.', { ic: 'hush' }),
  D('common', 'point', 'Point', 4, 'Pick a player to drink for {s} seconds, then they pick someone for a shorter one.', { ic: 'point' }),
  D('common', 'spin', 'Spin', 4, 'Pick a player to spin three times, then drink for {s} seconds.', { ic: 'spin' }),
  D('common', 'tiny', 'Tiny Sip', 2, 'Pick a player to take a tiny sip, {s} seconds, no more.', { ic: 'drop' }),
  D('common', 'whisper', 'Whisper', 3, 'Pick a player to drink {s} seconds without making a sound.', { ic: 'hush' }),
  D('common', 'pinky', 'Pinky Up', 3, 'Pick a player to drink {s} seconds with their pinky up.', { ic: 'hand' }),
  D('common', 'stare', 'The Stare', 3, 'Pick a player to drink {s} seconds while everyone stares at them.', { ic: 'eye' }),
  D('uncommon', 'kind', 'Compliment', 3, 'Pick a player: you each say something nice, then they drink {s} seconds.', { ic: 'heart' }),
  D('uncommon', 'tap', 'Triple Tap', 4, 'Pick a player to tap their can three times, then drink for {s} seconds.', { ic: 'tap' }),
  D('uncommon', 'hiccup', 'Hiccup', 3, 'Pick a player to fake a hiccup, then drink for {s} seconds.', { ic: 'drop' }),
  D('uncommon', 'rhyme', 'Rhyme Time', 4, 'Pick a player to say a rhyme, or drink for {s} seconds.', { ic: 'note' }),

  /* ---- RARE ---- */
  D('uncommon', 'pass', 'Sit Out', 4, 'Pick a player to sit out their next turn and drink for {s} seconds.', { tr: ['S', 'U', 'D'], skip: 1, ic: 'skip' }),
  D('uncommon', 'sip', 'Pick a Sip', 5, 'Pick a player to drink for {s} seconds.', { ic: 'drops' }),
  D('rare', 'dodge', 'Big Sip', 6, 'Pick a player to drink for {s} seconds.', { ic: 'glass' }),
  D('rare', 'clink', 'Clink', 5, 'You and a player both drink for {s} seconds, no breaks.', { tr: ['C', 'U', 'D'], both: 1, ic: 'cheers' }),
  D('rare', 'copycat', 'Copycat', 5, 'Pick a player to drink {s} seconds, then the player on their left drinks the same.', { ic: 'copy' }),
  D('rare', 'speed', 'Speed Round', 5, 'Pick a player to drink {s} seconds as fast as they can.', { ic: 'bolt' }),
  D('rare', 'lastcall', 'Last Call', 6, 'Pick a player to drink {s} seconds and stay silent until their next turn.', { ic: 'hush' }),
  D('uncommon', 'swapseat', 'Swap Seats', 5, 'Pick a player to swap seats with you, then drink {s} seconds.', { ic: 'swap' }),
  D('uncommon', 'standup', 'Stand Up', 5, 'Pick a player to stand on one foot and drink {s} seconds.', { ic: 'spin' }),
  D('rare', 'eyelock', 'Eye Lock', 5, 'Pick a player to drink {s} seconds while holding eye contact with you.', { ic: 'eye' }),
  D('rare', 'cats', 'Categories', 6, 'Pick a player to name five things in a category you choose, or drink {s} seconds.', { ic: 'list' }),
  D('rare', 'dizzy', 'Dizzy', 6, 'Pick a player to spin five times, then drink {s} seconds.', { ic: 'spin' }),

  /* ---- EPIC ---- */
  D('epic', 'all', 'Big Gulp', 6, 'Pick a player to take a huge {s}-second gulp.', { ic: 'gulp' }),
  D('epic', 'double', 'Double Trouble', 6, 'Pick a player to owe a double penalty next turn, plus {s} seconds now.', { debt: 1, ic: 'double' }),
  D('epic', 'ghost', 'Ghost', 6, 'Pick a player to sit out the next two turns and drink for {s} seconds.', { tr: ['S', 'U', 'D'], skip: 2, ic: 'ghost' }),
  D('epic', 'snipe', 'Snipe', 6, 'Pick a player to drink for {s} seconds.', { ic: 'target' }),
  D('epic', 'spotlight', 'Spotlight', 6, 'Pick a player to take their next penalty twice, plus {s} seconds now.', { debt: 1, ic: 'spot' }),
  D('epic', 'blackout', 'Blackout', 7, 'Pick a player to drink for {s} seconds with their eyes closed.', { ic: 'eyeoff' }),
  D('epic', 'encore', 'Encore', 6, 'Pick a player to repeat their last penalty, plus {s} seconds.', { ic: 'repeat' }),
  D('epic', 'hotseat', 'Hot Seat', 6, 'Pick a player to take the hot seat: anyone can ask a question, every refusal is {s} seconds.', { ic: 'seat' }),
  D('epic', 'lightning', 'Lightning', 7, 'Pick a player to drink {s} seconds in one go, as fast as humanly possible.', { ic: 'bolt' }),
  D('epic', 'rewind', 'Rewind', 6, 'Pick a player to drink again for their last penalty, {s} seconds.', { ic: 'repeat' }),
  D('epic', 'pressure', 'Pressure', 7, 'Pick a player to drink {s} seconds with no pauses while you count it down.', { ic: 'gauge' }),
  D('epic', 'tax', 'Tax', 6, 'Pick a player to drink {s} seconds, and anyone who laughs drinks 3 seconds.', { ic: 'coin' }),

  /* ---- LEGENDARY: the hardest blows. Half beers, chugs, and the game-long curses ---- */
  D('legendary', 'finish', 'Finish It', 0, 'Pick a player to drink half a beer.', { beer: 'half', ic: 'beer' }),
  D('legendary', 'halfpint', 'Half Pint', 0, 'Pick a player to drink half a beer, no sipping.', { beer: 'half', ic: 'beer' }),
  D('legendary', 'nuke', 'Nuke', 0, 'Pick a player to drink half a beer in one go.', { beer: 'half', ic: 'nuke' }),
  D('legendary', 'decree', 'Royal Decree', 9, 'Pick a player to chug with no breaks for {s} seconds.', { ic: 'crown' }),
  D('legendary', 'bounty', 'Bounty', 8, 'Pick a player to drink for {s} seconds.', { ic: 'target' }),
  D('legendary', 'inferno', 'Inferno', 9, 'Pick a player to chug for {s} seconds with their free hand in the air.', { ic: 'flame' }),
  D('legendary', 'gauntlet', 'Gauntlet', 8, 'Pick a player to drink {s} seconds, then every other player gives them a 2-second sip.', { ic: 'gauntlet' }),
  D('legendary', 'reverse', 'Hot Potato', 0, 'For the whole game: every penalty you would take goes to a player you pick first. They can hand it back once.', { whole: 1, ic: 'potato' }),
  D('legendary', 'waterfall', 'Waterfall', 0, 'For the whole game: whenever the player you pick drinks, everyone drinks with them until they stop.', { whole: 1, ic: 'waterfall' }),
  D('legendary', 'takeover', 'Takeover', 0, 'For the whole game: a player you pick drinks all of your penalties.', { whole: 1, ic: 'takeover' }),
  D('legendary', 'mate', 'Mate', 0, 'Pick a player to be your mate for the whole game: when one of you drinks, the other drinks too.', { whole: 1, ic: 'mate' }),
  D('legendary', 'rev', 'Reverse', 0, 'When a card hits you, send it straight back to the player who played it.', { def: 1, target: 'self', ic: 'undo' }),
  D('legendary', 'shield', 'Block', 0, 'When a card hits you, cancel it completely.', { def: 1, target: 'self', ic: 'shield' }),
  D('legendary', 'skipt', 'Skip Turn', 0, 'When a card hits you, cancel it, then sit out your next turn.', { def: 1, target: 'self', ic: 'skipt' }),

  /* ---- MYTHIC: the outside cards, they just make someone drink (and suffer) more ---- */
  D('legendary', 'wild', 'Wild Card', 37, 'Jackpot: pick a player to finish their whole beer and keep going, about {s} seconds in all.', { tr: ['C', 'U', 'D'], beer: 'whole', ic: 'wild' }),
  D('legendary', 'asshole', 'Asshole', 10, 'Pick 1 player to be the asshole. They do a 10 count, then for the rest of the game they must get whatever you or the group wants (drinks, snacks, errands).', { tr: ['C', 'U', 'D'], whole: 1, ic: 'ass' }),
  D('rare', 'butler', 'Butler', 0, 'Pick a player to be everyone’s butler for the whole game: drinks and snacks on request.', { tr: ['C', 'U', 'D'], whole: 1, ic: 'butler' }),
  D('rare', 'jester', 'Jester', 5, 'Pick a player to speak in a silly voice for the whole game. Every slip is {s} seconds.', { tr: ['C', 'U', 'D'], whole: 1, ic: 'jester' }),
  D('uncommon', 'mute', 'Mute', 6, 'Pick a player who can’t speak for the whole game. Every word is {s} seconds.', { tr: ['C', 'U', 'D'], whole: 1, ic: 'hush' }),
  D('epic', 'dare', 'Dare Master', 20, 'Pick a player to do a dare of your choice, or drink for {s} seconds.', { tr: ['C', 'U', 'D'], ic: 'dare' }),
  D('epic', 'sheriff', 'Sheriff', 0, 'You are the sheriff for the whole game: once per round you may hand out a 5-second penalty to anyone.', { tr: ['C', 'U', 'D'], whole: 1, target: 'self', ic: 'badge' }),
  D('uncommon', 'bard', 'Bard', 5, 'Pick a player to answer everything in rhyme for the whole game. Every miss is {s} seconds.', { tr: ['C', 'U', 'D'], whole: 1, ic: 'note' }),

  /* ---- CHAMPION: level 8 lets you play it twice a game, and the second play hits DOUBLE, blocked or not ---- */
  D('champion', 'twin', 'Twin Strike', 8, 'Pick a player to drink for {s} seconds. Level 8: play it twice in a game, and the second hit is double.', { ic: 'twin' }),
  D('champion', 'meteor', 'Meteor', 9, 'Pick a player to take a {s}-second hit. Level 8: play it twice, the second is double.', { ic: 'meteor' }),
  D('champion', 'thunder', 'Thunder Clap', 8, 'Pick a player to drink {s} seconds, and everyone else drinks 3 seconds with a clap. Second play is double.', { ic: 'bolt' }),
  D('champion', 'dragon', 'Dragon’s Breath', 10, 'Pick a player to chug for {s} seconds with no breaks. Second play is double.', { ic: 'dragon' }),
  D('champion', 'phoenix', 'Phoenix', 8, 'Pick a player to drink {s} seconds. If they block it, the card flies back to you. Second play is double.', { refund: 1, ic: 'phoenix' }),
  D('champion', 'eclipse', 'Eclipse', 8, 'Pick a player to sit out their next turn and drink {s} seconds. Second play is double.', { tr: ['S', 'U', 'D'], skip: 1, ic: 'eclipse' }),
  D('champion', 'apex', 'Apex', 0, 'Pick a player to drink half a beer. Second play is a whole beer.', { beer: 'half', ic: 'apex' }),
  D('champion', 'warlord', 'Warlord', 0, 'For the whole game: whenever you are hit, the player you pick drinks too.', { whole: 1, ic: 'warlord' })
];
module.exports = { DEFS };
