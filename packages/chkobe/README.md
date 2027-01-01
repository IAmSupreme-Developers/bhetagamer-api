# @beta-gamer/chkobe

The Chkobe table rules for beta-gamer, shared by the server and any app. It works like chess.js for a card game: the client asks the package which cards it may play, shows the play at once, and the server re-checks it with the same code.

**What it does not hold:** the deck, the other players' hands, shuffling, and which card a draw gives you. That is hidden information and stays on the server. So an app can predict *playing a card*, and can never predict what it *draws*. Everything in this package works from the public table (what every player can see), plus the few facts only the server knows, which it passes in.

No sockets, timers, randomness or I/O. State is plain JSON. No runtime dependencies.

## Install

```sh
npm install @beta-gamer/chkobe
```

## Use

```ts
import { canPlay, legalPlays, applyPlay, mustDeclareCheck } from '@beta-gamer/chkobe';

// `table` is the server's `publicState` (what everyone may see); `hand` is your own cards.
legalPlays(table, hand, myId);                    // the cards to highlight

const result = applyPlay(table, { playerId: myId, card, declaredSuit: 'spades' });
if (result.ok) {
  show(result.table);                             // draw the play at once; the input is never mutated
  send('chkobe:play', { roomId, playerId: myId, cardId: card.id, declaredSuit: 'spades' });
} else {
  console.log(result.reason);                     // 'not_your_turn' | 'invalid_card' | 'no_cards' | 'game_over' | ...
}

mustDeclareCheck(table, myId);                    // true when playing leaves you one card: send declareCheck: true
```

The server keeps the deck and the hands, and asks the package for everything the table does:

```ts
import { applyPlay, drawPlan, applyDraw } from '@beta-gamer/chkobe';

// A play: the server has checked the card is in the player's hand.
const played = applyPlay(table, { playerId, card, declaredSuit }, rules, { groups, hands });

// A draw: ask how many cards to take, take them from the real deck, then record the result.
const plan = drawPlan(table, playerId, rules);          // { ok: true, kind: 'pickup' | 'voluntary', count }
const drawn = takeFromDeck(plan.count);                  // the server's secret
const drew = applyDraw(table, playerId, drawn.length, rules, { reshuffled, deckCount });
```

There is also a chess.js-style class that holds one table: `new Chkobe(table)` with `canPlay`, `legalPlays`, `play`, `draw`, `penalty`, `declareCheck`, `removePlayer`, `state()`.

## Functions

| Function | What it answers |
| --- | --- |
| `canPlay(table, card, playerId, rules?)` | Can this card be played right now by this player? |
| `legalPlays(table, hand, playerId, rules?)` | The playable cards in a hand |
| `applyPlay(table, play, rules?, { groups?, hands? })` | The table after a card is played, or why not |
| `drawPlan(table, playerId, rules?)` | Would a draw absorb a pickup or be a normal draw, and how many cards |
| `applyDraw(table, playerId, drawn, rules?, { reshuffled?, deckCount? })` | The table after the player drew `drawn` cards |
| `applyPenalty(table, playerId, drawn, options?)` | The table after the "check" penalty draw (no turn change) |
| `declareCheck(table, playerId)` | "Check!" (only with exactly one card left) |
| `mustDeclareCheck(table, playerId, rules?)` | Would playing a card leave one card, so check is required? |
| `removePlayer(table, groups, playerId, rules?)` | A player leaves (AFK forfeit): new table and new teams |
| `isChkobeTable(value)` | Shape check for a table from the network |

`groups` is the team layout (each inner array is one team); it defaults to everyone playing alone. `hands` (every player's cards after the play) is only read by the `weighted_score` win condition, which is why that condition cannot be settled in an app: without it `applyPlay` answers `hands_required`.

## Formats

- **Table** (`ChkobeTable`): `{ discardPile, deckCount, currentTurn, activeSuit, pendingPickup, finishedPlayers, gameOver, winners, players: [{ id, handCount, declaredCheck, position? }] }`. It is the server's `publicState` without anybody's `hand`. Results never carry a hand, even if the input did.
- **Card**: `{ id, rank, suit, isJoker }`, ranks `2` to `10`, `J`, `Q`, `K`, `A`, `JOKER`; suits `hearts`, `diamonds`, `spades`, `clubs` (jokers are `red` or `black`).
- **Play**: `{ playerId, card, declaredSuit? }`.
- Results are `{ ok: true, table, events }` or `{ ok: false, reason }`. Functions never mutate their input.

## The reveal (0.2.0)

The match record (`buildMatchRecord`) has only public facts, so it can be shown to anyone. A match **reveal** is the other half: the cards each player was dealt and every card they drew, in order. The server makes it when a match ends and sends it to the tenant only (the `reveal` field of the `game.ended` record), never to the table while the match is on, because it is exactly the hidden information. It lets a game review say what a player could have played.

| Function | What it answers |
| --- | --- |
| `handsOf(record, reveal, playerId)` | That player's hand before every action of the record (and at the end), or why the reveal does not fit |
| `verifyReveal(record, reveal)` | Does every revealed hand fit the record: the right number of cards at the deal and at each draw, each card played was in the hand, no card in two hands, the end matches the final table |
| `revealFor(reveal, playerIds)` | A copy with only those players' cards: what to send along when one player asks for a review of their own match |
| `isDeckCard(value)` | Is this one of the 54 cards of the deck, written as the server writes it |

`reveal` is `{ dealt: { [playerId]: Card[] }, drawn: [{ at, playerId, cards }] }`: `at` is the index in the record's `moves` of the `draw` or `penalty` action that took the cards. A reveal that lists only some players is fine; the others stay unknown.

## Rules (the shipped `CHKOBE_RULES`)

- 2 to 8 players, one to a group; 6 cards each at most (`CHKOBE_MAX_HAND`: 8 players x 6 cards = 48 of the 53 that can be dealt, 7 each would need 56); a tenant may ask for fewer, never more; the starter card is never a joker or a special card.
- A card matches the top card by suit or by rank. A joker on the pile counts as its colour (red = hearts or diamonds, black = spades or clubs).
- **Jokers are red or black and are not wild.** A red joker can be played on a red card (hearts, diamonds) and a black joker on a black card (spades, clubs). Either joker can be played on any joker. After a J, the suit it asked for decides (a red joker goes on asked-for hearts or diamonds, a black joker on spades or clubs).
- **7**: the next player picks up 2. **Joker**: the next player picks up 4. **A**: skips the next player. **J**: wild (unless a pickup is waiting) and names a suit that the next card must match.
- With a pickup waiting no normal card can be played, and by default no joker either; you draw it (and your turn ends).
- With no playable card you draw one card and your turn ends.
- Playing your second-to-last card requires calling "check"; if you don't, you draw 1 as a penalty at your next play.
- The first player to empty their hand wins (their whole team wins).
- **Optional `placesPaid`** (not set by default, which is the line above): with everyone on their own, `placesPaid: 2` or `3` plays on until that many players have emptied their hands and the places are the finishing order; a player left alone takes the last place. With teams it is ignored.

The rule table also supports options the shipped rules leave off: stacking, counters, passers, other win conditions (`last_standing`, `weighted_score`), counter-clockwise play, other draw sizes. They are tested against the original engine.

### Joker options

- **Joker over pick cards, whatever the colour.** Some tables let a joker go onto a waiting 7 or a waiting joker regardless of colour. Write it as rule data by listing `'JOKER'` in that pick card's `stackableWith` (the joker adds its 4 to the pickup), `counters` (the joker cancels the pickup) or `passers` (the joker passes the pickup to the next player): over a 7 by editing `specialCards['7']`, over a joker by editing `specialCards['JOKER']`, or both. The card being stackable (`stackable: true`) is needed for `stackableWith`. `test/rules.test.ts` shows the stacking version.
- **Wild joker (the original engine's rule).** Set `wild: true` on `specialCards['JOKER']`: a joker is then playable on anything, even on a pickup you owe, where it changes nothing (see STATUS.md).

## Versions

`RULES_VERSION` equals the package version. Which plays are legal or what a result is only changes in a major version. Servers send `rulesVersion` in `game:started` and the reconnect payload; if its major version is newer than your package's, stop predicting locally and follow the server.

## Test vectors

`@beta-gamer/chkobe/vectors` is a JSON file of recorded cases (plays, draws, penalties, check, leaving) on five rule sets. The expected answers were recorded from the server's original engine, not from this package. Run the file through the matching functions in your own app's tests to prove client and server agree.
