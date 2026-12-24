'use client';

import { useEffect, useState } from 'react';
import type { Card, Suit } from '@beta-gamer/chkobe';
import { CardBack, HandCard, PlayingCard } from './Cards';
import { Page, Pill, Spinner } from './Shell';
import type { PillState } from './Shell';
import {
  ClientState, SUITS, canDraw, checkApplies, drawLabel, feedText, nameOf, needsSuit, opponentsInOrder, playableCardIds,
  reasonText, suitSymbol, turnPlayerId, verdictFor,
} from '../_lib/machine';

export interface GameActions {
  play: (cardId: string, declaredSuit?: Suit) => void;
  draw: () => void;
  toggleCheck: () => void;
  resign: () => void;
  leaveQueue: () => void;
  findMatch: () => void;
  retryJoin: () => void;
  dismissNotice: () => void;
  /** Only offered when a fresh game can be started from here (the mock hosted server). */
  playAgain?: () => void;
}

/** Re-renders every second while `active`, for countdowns. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

function pillFor(state: ClientState): PillState {
  if (state.phase === 'connecting' && !state.connected) return 'idle';
  return state.connected ? 'online' : 'reconnecting';
}

/** Everything the page shows for a given client state. Pure: no socket in here, so it renders from any state. */
export function GameView({ state, actions }: { state: ClientState; actions: GameActions }) {
  const showPill = !state.fatal && state.phase !== 'closed';
  return (
    <Page right={showPill ? <Pill state={pillFor(state)} /> : null}>
      {state.fatal ? <Closed message={state.fatal.message} /> : null}
      {!state.fatal && state.phase === 'connecting' ? <Connecting connected={state.connected} /> : null}
      {!state.fatal && state.phase === 'waiting' ? <Waiting state={state} actions={actions} /> : null}
      {!state.fatal && (state.phase === 'playing' || state.phase === 'over') ? <Match state={state} actions={actions} /> : null}
      {state.phase === 'closed' && !state.fatal ? <Closed message="This match is no longer available." /> : null}
    </Page>
  );
}

export function Closed({ message }: { message: string }) {
  return (
    <section className="cc-card-panel cc-center" role="alert">
      <h2>Can’t open this game</h2>
      <p className="cc-muted">{message}</p>
      <a className="cc-btn" href="/games/checkupcards">Back to Check-up Cards</a>
    </section>
  );
}

function Connecting({ connected }: { connected: boolean }) {
  return (
    <section className="cc-card-panel cc-center">
      <Spinner />
      <p className="cc-muted">{connected ? 'Checking for a game in progress…' : 'Connecting…'}</p>
    </section>
  );
}

function Waiting({ state, actions }: { state: ClientState; actions: GameActions }) {
  const w = state.waiting;
  const [copied, setCopied] = useState(false);
  if (!w) return null;

  const offline = !state.connected ? <div className="cc-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null;
  const count = typeof w.playerCount === 'number' ? <p className="cc-muted" role="status">{w.playerCount} of {w.needed} players have joined.</p> : null;

  if (w.kind === 'queue') {
    return (
      <>
        {offline}
        <section className="cc-card-panel cc-center">
          <Spinner />
          <h2>Finding opponents</h2>
          <p className="cc-muted">The game starts as soon as another player is found. Keep this page open.</p>
          <button type="button" className="cc-btn" onClick={actions.leaveQueue}>Leave queue</button>
        </section>
      </>
    );
  }
  if (w.kind === 'left') {
    return (
      <section className="cc-card-panel cc-center">
        <h2>You left the queue</h2>
        <button type="button" className="cc-btn" data-variant="primary" onClick={actions.findMatch}>Find a match</button>
      </section>
    );
  }
  if (w.kind === 'host') {
    const code = w.roomCode ?? state.roomCode ?? '';
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(code);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } catch { /* clipboard blocked: the code is on screen anyway */ }
    };
    return (
      <>
        {offline}
        <section className="cc-card-panel cc-center">
          <h2>Waiting for players</h2>
          <p className="cc-muted">Share this room code. The game starts when the room is full.</p>
          <div className="cc-code" aria-label={`Room code ${code.split('').join(' ')}`}>{code}</div>
          {count}
          <button type="button" className="cc-btn" onClick={copy}>{copied ? 'Copied' : 'Copy code'}</button>
        </section>
      </>
    );
  }
  if (w.kind === 'join') {
    const problem = w.joinProblem;
    const text =
      problem === 'full' ? 'That room is already full.'
      : problem === 'started' ? 'That game has already started.'
      : problem === 'wrong_game' ? 'That room is for a different game.'
      : null;
    return (
      <>
        {offline}
        <section className="cc-card-panel cc-center">
          {text ? (
            <>
              <h2>Can’t join this room</h2>
              <p className="cc-muted" role="alert">{text}</p>
            </>
          ) : (
            <>
              <Spinner />
              <h2>Joining room {w.roomCode}</h2>
              <p className="cc-muted">{problem === 'not_found' ? 'Waiting for the host to open the room…' : 'One moment.'}</p>
              {count}
              {problem === 'not_found' ? <button type="button" className="cc-btn" onClick={actions.retryJoin}>Try again now</button> : null}
            </>
          )}
        </section>
      </>
    );
  }
  // hosted
  return (
    <>
      {offline}
      <section className="cc-card-panel cc-center">
        <Spinner />
        <h2>You’re in</h2>
        <p className="cc-muted">Waiting for the organiser to start the match.</p>
      </section>
    </>
  );
}

function Match({ state, actions }: { state: ClientState; actions: GameActions }) {
  const [confirmingResign, setConfirmingResign] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const now = useNow(state.afk !== null);

  const table = state.shown;
  const over = state.phase === 'over';
  const isPlayer = state.role === 'player';
  const verdict = verdictFor(state);
  const turnId = over ? undefined : turnPlayerId(table);
  const playable = over ? [] : playableCardIds(state);
  const myTurnNow = isPlayer && !over && state.pending === null && turnPlayerId(state.confirmed) === state.playerId;

  // A suit choice only makes sense while it is still my turn and the card is still in my hand.
  useEffect(() => {
    if (choosing && (!myTurnNow || !state.shownHand.some((c) => c.id === choosing))) setChoosing(null);
  }, [choosing, myTurnNow, state.shownHand]);

  if (!table) return null;

  const afkSeconds = state.afk ? Math.max(0, Math.ceil((state.afk.deadline - now) / 1000)) : null;
  const afkIsMe = state.afk?.playerId === state.playerId;
  const top: Card | undefined = table.discardPile[table.discardPile.length - 1];
  const owed = table.pendingPickup;
  const owedToMe = !!owed && table.players[owed.targetPlayerIndex]?.id === state.playerId;
  const owedName = owed ? nameOf(state, table.players[owed.targetPlayerIndex]?.id) || 'A player' : '';

  let turnText: string;
  if (over) turnText = 'Game over';
  else if (!isPlayer) turnText = `${nameOf(state, turnId) || 'A player'}’s turn`;
  else if (state.pending?.kind === 'draw') turnText = 'Drawing…';
  else if (myTurnNow) turnText = owedToMe && owed ? `Your turn: you owe a pickup of ${owed.total}` : 'Your turn';
  else turnText = `${nameOf(state, turnId) || 'Your opponent'} is thinking…`;

  const chooseCard = (card: Card) => {
    if (needsSuit(state, card)) setChoosing(card.id);
    else actions.play(card.id);
  };

  const seatInfo = (id: string) => {
    const p = table.players.find((q) => q.id === id);
    const active = id === turnId;
    const offline = state.offlinePlayers.includes(id);
    const afkHere = !over && afkSeconds !== null && state.afk?.playerId === id;
    const tag = offline ? 'Offline' : afkHere ? `Move in ${afkSeconds}s` : active ? 'To move' : p?.position ? `Finished #${p.position}` : '';
    return { id, name: nameOf(state, id) || 'Player', count: p?.handCount ?? 0, check: !!p?.declaredCheck, active, offline, tag, tone: active && !offline };
  };
  const opponents = opponentsInOrder(state).map(seatInfo);
  const canResign = isPlayer && table.players.length === 2;
  const mustDraw = playable.length === 0;
  const chosenCard = choosing ? state.shownHand.find((c) => c.id === choosing) : undefined;

  return (
    <>
      {state.versions === 'server_newer' ? (
        <div className="cc-banner" data-tone="warn" role="status">This game server uses newer rules than this page. Plays are checked by the server only.</div>
      ) : null}
      {!state.connected ? <div className="cc-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null}

      <section className="cc-table" aria-label="The table">
        <div className="cc-opponents">
          {opponents.map((o) => (
            <div key={o.id} className="cc-opp" data-active={o.active ? 'true' : 'false'} data-offline={o.offline ? 'true' : undefined}>
              <div className="cc-opp-info">
                <div className="cc-opp-name">{o.name}</div>
                <div className="cc-opp-tag" data-tone={o.tone ? 'turn' : undefined}>
                  {o.tag || '\u00a0'}
                  {o.check ? <span className="cc-badge">Check!</span> : null}
                </div>
              </div>
              <div className="cc-opp-count" aria-label={`${o.count} ${o.count === 1 ? 'card' : 'cards'} in hand`}>
                <CardBack size="sm" />
                <span>{o.count}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="cc-piles">
          <div className="cc-pile">
            <CardBack />
            <span className="cc-pile-label">Deck · {table.deckCount}</span>
          </div>
          <div className="cc-pile">
            {top ? (
              <div key={top.id} className={state.lastPlay?.card.id === top.id ? 'cc-play-in' : undefined}><PlayingCard card={top} /></div>
            ) : <CardBack />}
            <span className="cc-pile-label">Discard</span>
          </div>
        </div>

        <div className="cc-chips" aria-live="polite">
          {table.activeSuit ? (
            <span className="cc-chip" data-red={table.activeSuit === 'hearts' || table.activeSuit === 'diamonds' ? 'true' : 'false'}>
              Suit: <span className="cc-chip-suit">{suitSymbol(table.activeSuit)}</span> {table.activeSuit}
            </span>
          ) : null}
          {owed ? <span className="cc-chip" data-tone="alert">{owedToMe ? 'You owe' : `${owedName} owes`} a pickup of {owed.total}</span> : null}
        </div>

        <p className="cc-turn" data-mine={myTurnNow ? 'true' : 'false'} role="status" aria-live="polite">
          {!over ? <span className="cc-turn-dot" aria-hidden="true" /> : null}
          <span>{turnText}</span>
        </p>

        <ul className="cc-feed" aria-label="Recent plays">
          {state.feed.map((item) => <li key={item.id}>{feedText(state, item)}</li>)}
        </ul>
      </section>

      {afkIsMe && afkSeconds !== null && !over ? (
        <div className="cc-banner" data-tone="warn" role="status"><span>Play or draw within {afkSeconds}s or you forfeit.</span></div>
      ) : null}
      {state.offlinePlayers.some((id) => id !== state.playerId) && !over ? (
        <div className="cc-banner" data-tone="warn" role="status">A player disconnected. They have a minute to come back.</div>
      ) : null}
      {state.owesPenalty && !over ? (
        <div className="cc-banner" data-tone="warn" role="status">You didn’t call Check! You’ll draw a penalty card when you next play.</div>
      ) : null}
      {state.notice ? (
        <div className="cc-banner" data-tone="err" role="alert">
          <span>{state.notice}</span>
          <button type="button" onClick={actions.dismissNotice} aria-label="Dismiss message">OK</button>
        </div>
      ) : null}

      {isPlayer && !over ? (
        <section className="cc-me" aria-label="Your hand">
          <div className="cc-me-head">
            <span className="cc-me-title">Your hand · {state.shownHand.length}</span>
            {checkApplies(state) ? (
              <button type="button" className="cc-btn" data-variant="gold" data-size="sm" aria-pressed={state.wantsCheck} onClick={actions.toggleCheck}>
                {state.wantsCheck ? 'Check! called' : 'Call Check!'}
              </button>
            ) : null}
          </div>

          {chosenCard ? (
            <div role="group" aria-label="Choose a suit">
              <p className="cc-muted" style={{ marginBottom: 8 }}>Which suit should the next card be?</p>
              <div className="cc-suits">
                {SUITS.map((suit) => (
                  <button
                    key={suit}
                    type="button"
                    className="cc-suit"
                    data-red={suit === 'hearts' || suit === 'diamonds' ? 'true' : 'false'}
                    aria-label={suit}
                    onClick={() => { setChoosing(null); actions.play(chosenCard.id, suit); }}
                  >
                    {suitSymbol(suit)}
                  </button>
                ))}
              </div>
              <button type="button" className="cc-link" style={{ marginTop: 8 }} onClick={() => setChoosing(null)}>Cancel</button>
            </div>
          ) : null}

          <div className="cc-hand">
            {state.shownHand.map((card) => (
              <HandCard key={card.id} card={card} playable={playable.includes(card.id)} chosen={card.id === choosing} onChoose={chooseCard} />
            ))}
          </div>

          {checkApplies(state) ? (
            <p className="cc-note">
              {state.wantsCheck
                ? 'Check! is called. Now play a card.'
                : 'Playing a card leaves you with one. Call Check! first, or you’ll draw a penalty card.'}
            </p>
          ) : null}

          <div className="cc-toolbar">
            <button
              type="button"
              className="cc-btn"
              data-variant={canDraw(state) && (mustDraw || owedToMe) ? 'primary' : undefined}
              disabled={!canDraw(state)}
              onClick={actions.draw}
            >
              {state.pending?.kind === 'draw' ? 'Drawing…' : drawLabel(state)}
            </button>
            {canResign ? (
              <div className="cc-toolbar-group">
                {confirmingResign ? (
                  <>
                    <button type="button" className="cc-btn" data-size="sm" data-variant="danger" onClick={() => { setConfirmingResign(false); actions.resign(); }}>Yes, resign</button>
                    <button type="button" className="cc-btn" data-size="sm" onClick={() => setConfirmingResign(false)}>Keep playing</button>
                  </>
                ) : (
                  <button type="button" className="cc-btn" data-size="sm" onClick={() => setConfirmingResign(true)}>Resign</button>
                )}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {!isPlayer && !over ? (
        <p className="cc-note">Watching{state.spectators > 0 ? ` with ${state.spectators} ${state.spectators === 1 ? 'viewer' : 'viewers'}` : ''}. You can see the table, never anyone’s cards.</p>
      ) : null}

      {over ? (
        <section className="cc-card-panel cc-result" data-verdict={verdict ?? undefined} role="status">
          <h2>
            {verdict === 'win' ? 'You won' : verdict === 'lose' ? 'You lost'
              : state.outcome && state.outcome.winnerIds.length > 0 ? `${state.outcome.winnerIds.map((id) => nameOf(state, id) || 'Player').join(' and ')} won` : 'Game over'}
          </h2>
          <p className="cc-muted">{reasonText(state)}</p>
          {isPlayer && state.shownHand.length > 0 ? (
            <div className="cc-hand" aria-label="Your cards at the end">
              {state.shownHand.map((card) => <PlayingCard key={card.id} card={card} />)}
            </div>
          ) : null}
          {actions.playAgain ? (
            <div className="cc-actions">
              <button type="button" className="cc-btn" data-variant="primary" onClick={actions.playAgain}>Play again</button>
              <a className="cc-btn" href="/games/checkupcards">Home</a>
            </div>
          ) : (
            <p className="cc-note">This match is finished. Return to the app to play again.</p>
          )}
        </section>
      ) : null}
    </>
  );
}
