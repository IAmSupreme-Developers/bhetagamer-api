'use client';

import { useEffect, useState } from 'react';
import type { Mark } from '@beta-gamer/tictactoe';
import { Board, Glyph } from './Board';
import { TTT_CSS } from './styles';
import {
  ClientState, isMyTurn, localStatus, nameOf, playableCells, reasonText, seatMark, verdictFor,
} from '../_lib/machine';

export interface GameActions {
  play: (cell: number) => void;
  resign: () => void;
  leaveQueue: () => void;
  findMatch: () => void;
  retryJoin: () => void;
  dismissNotice: () => void;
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

export function Page({ children }: { children: React.ReactNode }) {
  return (
    <main className="ttt-root">
      <style>{TTT_CSS}</style>
      <div className="ttt-shell">{children}</div>
    </main>
  );
}

function Spinner() {
  return <div className="ttt-spinner" role="status" aria-label="Loading" />;
}

/** Everything the page shows for a given client state. Pure: no socket in here, so it renders from any state. */
export function GameView({ state, actions }: { state: ClientState; actions: GameActions }) {
  return (
    <Page>
      <h1 className="ttt-title">Tic-Tac-Toe</h1>
      {state.fatal ? <Closed message={state.fatal.message} /> : null}
      {!state.fatal && state.phase === 'connecting' ? <Connecting connected={state.connected} /> : null}
      {!state.fatal && state.phase === 'waiting' ? <Waiting state={state} actions={actions} /> : null}
      {!state.fatal && (state.phase === 'playing' || state.phase === 'over') ? <Match state={state} actions={actions} /> : null}
      {state.phase === 'closed' && !state.fatal ? <Closed message="This match is no longer available." /> : null}
    </Page>
  );
}

function Closed({ message }: { message: string }) {
  return (
    <section className="ttt-card ttt-center" role="alert">
      <h2>Can’t open this game</h2>
      <p>{message}</p>
    </section>
  );
}

function Connecting({ connected }: { connected: boolean }) {
  return (
    <section className="ttt-card ttt-center">
      <Spinner />
      <p>{connected ? 'Checking for a game in progress…' : 'Connecting…'}</p>
    </section>
  );
}

function Waiting({ state, actions }: { state: ClientState; actions: GameActions }) {
  const w = state.waiting;
  const [copied, setCopied] = useState(false);
  if (!w) return null;

  const offline = !state.connected ? <div className="ttt-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null;

  if (w.kind === 'queue') {
    return (
      <>
        {offline}
        <section className="ttt-card ttt-center">
          <Spinner />
          <h2>Finding an opponent…</h2>
          <p className="ttt-sub">This usually takes a few seconds. Keep this page open.</p>
          <button type="button" className="ttt-btn" onClick={actions.leaveQueue}>Leave queue</button>
        </section>
      </>
    );
  }
  if (w.kind === 'left') {
    return (
      <section className="ttt-card ttt-center">
        <h2>You left the queue</h2>
        <button type="button" className="ttt-btn" data-variant="primary" onClick={actions.findMatch}>Find a match</button>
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
        <section className="ttt-card ttt-center">
          <h2>Waiting for your friend</h2>
          <p className="ttt-sub">Share this room code. The game starts when they join.</p>
          <div className="ttt-code" aria-label={`Room code ${code.split('').join(' ')}`}>{code}</div>
          <button type="button" className="ttt-btn" onClick={copy}>{copied ? 'Copied' : 'Copy code'}</button>
          <Spinner />
        </section>
      </>
    );
  }
  if (w.kind === 'join') {
    const problem = w.joinProblem;
    const text =
      problem === 'full' ? 'That room already has two players.'
      : problem === 'started' ? 'That game has already started.'
      : problem === 'wrong_game' ? 'That room is for a different game.'
      : null;
    return (
      <>
        {offline}
        <section className="ttt-card ttt-center">
          {text ? (
            <>
              <h2>Can’t join this room</h2>
              <p role="alert">{text}</p>
            </>
          ) : (
            <>
              <Spinner />
              <h2>Joining room {w.roomCode}…</h2>
              <p className="ttt-sub">{problem === 'not_found' ? 'Waiting for the host to open the room…' : 'One moment.'}</p>
              {problem === 'not_found' ? <button type="button" className="ttt-btn" onClick={actions.retryJoin}>Try again now</button> : null}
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
      <section className="ttt-card ttt-center">
        <Spinner />
        <h2>You’re in</h2>
        <p className="ttt-sub">Waiting for the organiser to start the match.</p>
      </section>
    </>
  );
}

function PlayerChip({ name, mark, active, offline, you }: { name: string; mark: Mark; active: boolean; offline: boolean; you: boolean }) {
  return (
    <div className="ttt-player" data-active={active ? 'true' : 'false'} data-offline={offline ? 'true' : undefined}>
      <span className="ttt-player-mark"><Glyph mark={mark} /></span>
      <span style={{ minWidth: 0 }}>
        <div className="ttt-player-name">{name}</div>
        <div className="ttt-player-tag">{offline ? 'Offline' : you ? 'You' : active ? 'To move' : '\u00a0'}</div>
      </span>
    </div>
  );
}

function Match({ state, actions }: { state: ClientState; actions: GameActions }) {
  const [confirmingResign, setConfirmingResign] = useState(false);
  const now = useNow(state.afk !== null);
  const over = state.phase === 'over';
  const local = localStatus(state);
  const winningLine = state.outcome?.winningLine ?? (local.over ? local.winningLine : null);
  const myTurn = isMyTurn(state) && !over;
  const turnPlayerId = state.players[state.turnSeat]?.id;
  const isPlayer = state.role === 'player';
  const playable = over ? [] : playableCells(state);

  let statusText: string;
  if (over) statusText = 'Game over';
  else if (!isPlayer) statusText = `${nameOf(state, turnPlayerId) || 'A player'} to move`;
  else if (state.pending) statusText = 'Sending your move…';
  else if (myTurn) statusText = 'Your turn';
  else statusText = `${nameOf(state, turnPlayerId) || 'Your opponent'} is thinking…`;

  const afkSeconds = state.afk ? Math.max(0, Math.ceil((state.afk.deadline - now) / 1000)) : null;
  const afkIsMe = state.afk?.playerId === state.playerId;
  const verdict = verdictFor(state);

  return (
    <>
      {!state.connected ? <div className="ttt-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null}
      {state.rules === 'server_newer' ? (
        <div className="ttt-banner" data-tone="warn" role="status">This game server uses newer rules than this page. Moves are checked by the server only.</div>
      ) : null}

      <div className="ttt-players">
        {[0, 1].map((seat) => {
          const p = state.players[seat];
          return (
            <PlayerChip
              key={seat}
              name={p?.username ?? '…'}
              mark={seatMark(seat)}
              active={!over && p !== undefined && p.id === turnPlayerId}
              offline={p ? state.offlinePlayers.includes(p.id) : false}
              you={p !== undefined && p.id === state.playerId}
            />
          );
        })}
      </div>

      <p className="ttt-status" role="status" aria-live="polite">{statusText}</p>

      <Board
        cells={state.shown}
        playable={playable}
        winningLine={winningLine}
        pendingCell={state.pending?.cell ?? null}
        ghost={state.mark}
        onPlay={actions.play}
      />

      {afkSeconds !== null && !over ? (
        <div className="ttt-banner" data-tone="warn" role="status">
          <span>{afkIsMe ? `Make a move within ${afkSeconds}s or you forfeit.` : `${nameOf(state, state.afk?.playerId)} has ${afkSeconds}s to move.`}</span>
        </div>
      ) : null}

      {state.offlinePlayers.some((id) => id !== state.playerId) && !over ? (
        <div className="ttt-banner" data-tone="warn" role="status">Your opponent disconnected. They have a minute to come back.</div>
      ) : null}

      {state.notice ? (
        <div className="ttt-banner" data-tone="err" role="alert">
          <span>{state.notice}</span>
          <button type="button" onClick={actions.dismissNotice} aria-label="Dismiss message">OK</button>
        </div>
      ) : null}

      {over ? (
        <section className="ttt-card ttt-result" data-verdict={verdict ?? undefined} role="status">
          <h2>
            {verdict === 'win' ? 'You won!' : verdict === 'lose' ? 'You lost' : verdict === 'draw' ? 'It’s a draw' : state.outcome?.winnerId ? `${nameOf(state, state.outcome.winnerId)} won` : 'Game over'}
          </h2>
          <p>{reasonText(state)}</p>
          <p className="ttt-sub">This match is finished. Return to the app to play again.</p>
        </section>
      ) : null}

      {!over && isPlayer ? (
        <div className="ttt-row">
          {confirmingResign ? (
            <>
              <button type="button" className="ttt-btn" data-variant="danger" onClick={() => { setConfirmingResign(false); actions.resign(); }}>Yes, resign</button>
              <button type="button" className="ttt-btn" onClick={() => setConfirmingResign(false)}>Keep playing</button>
            </>
          ) : (
            <button type="button" className="ttt-btn" onClick={() => setConfirmingResign(true)}>Resign</button>
          )}
        </div>
      ) : null}

      {!isPlayer ? <p className="ttt-sub ttt-center">Watching{state.spectators > 0 ? ` with ${state.spectators} ${state.spectators === 1 ? 'viewer' : 'viewers'}` : ''}</p> : null}
    </>
  );
}
