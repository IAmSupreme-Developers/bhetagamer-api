'use client';

import { useEffect, useState } from 'react';
import { Board } from './Board';
import { Page, Pill, PlayersRow, Spinner, TurnLine } from './Shell';
import type { PillState } from './Shell';
import {
  ClientState, discOfSeat, isMyTurn, localStatus, myDisc, nameOf, playableColumns, reasonText, turnDisc, verdictFor,
} from '../_lib/machine';

export interface GameActions {
  play: (column: number) => void;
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

const MIRROR_KEY = 'c4:mirrored';

/** The left-handed layout choice, remembered on this device. Reads storage after mount so the server render matches. */
function useMirrored(): [boolean, () => void] {
  const [mirrored, setMirrored] = useState(false);
  useEffect(() => {
    try { setMirrored(window.localStorage.getItem(MIRROR_KEY) === '1'); } catch { /* storage blocked: default layout */ }
  }, []);
  const toggle = () => setMirrored((m) => {
    const next = !m;
    try { window.localStorage.setItem(MIRROR_KEY, next ? '1' : '0'); } catch { /* not remembered, still works */ }
    return next;
  });
  return [mirrored, toggle];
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
    <section className="c4-card c4-center" role="alert">
      <h2>Can’t open this game</h2>
      <p className="c4-muted">{message}</p>
      <a className="c4-btn" href="/games/connect4">Back to Connect 4</a>
    </section>
  );
}

function Connecting({ connected }: { connected: boolean }) {
  return (
    <section className="c4-card c4-center">
      <Spinner />
      <p className="c4-muted">{connected ? 'Checking for a game in progress…' : 'Connecting…'}</p>
    </section>
  );
}

function Waiting({ state, actions }: { state: ClientState; actions: GameActions }) {
  const w = state.waiting;
  const [copied, setCopied] = useState(false);
  if (!w) return null;

  const offline = !state.connected ? <div className="c4-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null;

  if (w.kind === 'queue') {
    return (
      <>
        {offline}
        <section className="c4-card c4-center">
          <Spinner />
          <h2>Finding an opponent</h2>
          <p className="c4-muted">This usually takes a few seconds. Keep this page open.</p>
          <button type="button" className="c4-btn" onClick={actions.leaveQueue}>Leave queue</button>
        </section>
      </>
    );
  }
  if (w.kind === 'left') {
    return (
      <section className="c4-card c4-center">
        <h2>You left the queue</h2>
        <button type="button" className="c4-btn" data-variant="primary" onClick={actions.findMatch}>Find a match</button>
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
        <section className="c4-card c4-center">
          <h2>Waiting for your friend</h2>
          <p className="c4-muted">Share this room code. The game starts when they join.</p>
          <div className="c4-code" aria-label={`Room code ${code.split('').join(' ')}`}>{code}</div>
          <button type="button" className="c4-btn" onClick={copy}>{copied ? 'Copied' : 'Copy code'}</button>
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
        <section className="c4-card c4-center">
          {text ? (
            <>
              <h2>Can’t join this room</h2>
              <p className="c4-muted" role="alert">{text}</p>
            </>
          ) : (
            <>
              <Spinner />
              <h2>Joining room {w.roomCode}</h2>
              <p className="c4-muted">{problem === 'not_found' ? 'Waiting for the host to open the room…' : 'One moment.'}</p>
              {problem === 'not_found' ? <button type="button" className="c4-btn" onClick={actions.retryJoin}>Try again now</button> : null}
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
      <section className="c4-card c4-center">
        <Spinner />
        <h2>You’re in</h2>
        <p className="c4-muted">Waiting for the organiser to start the match.</p>
      </section>
    </>
  );
}

function Match({ state, actions }: { state: ClientState; actions: GameActions }) {
  const [confirmingResign, setConfirmingResign] = useState(false);
  const [mirrored, toggleMirrored] = useMirrored();
  const now = useNow(state.afk !== null);

  const over = state.phase === 'over';
  const isPlayer = state.role === 'player';
  const local = localStatus(state);
  const winningCells = state.outcome?.winningCells ?? (local.over && local.reason === 'line' ? local.winningCells : null);
  const myTurn = isMyTurn(state) && !over;
  const turnSeat = state.turnSeat;
  const turnPlayerId = state.players[turnSeat]?.id;
  const playable = over ? [] : playableColumns(state);
  const mine = myDisc(state);
  const verdict = verdictFor(state);

  // Once my disc is down and waiting on the server, show it as the opponent's turn: it feels instant, and flips back on a rollback.
  const sent = state.pending !== null;
  let turnText: string;
  let turnShown = turnDisc(state);
  let turnMine = false;
  if (over) { turnText = 'Game over'; }
  else if (!isPlayer) { turnText = `${nameOf(state, turnPlayerId) || 'A player'}’s turn`; }
  else if (sent) { turnText = `${nameOf(state, state.players.find((p) => p.id !== state.playerId)?.id) || 'Your opponent'}’s turn`; turnShown = mine === 'red' ? 'yellow' : 'red'; }
  else if (myTurn) { turnText = 'Your turn'; turnMine = true; }
  else { turnText = `${nameOf(state, turnPlayerId) || 'Your opponent'} is thinking…`; }

  const afkSeconds = state.afk ? Math.max(0, Math.ceil((state.afk.deadline - now) / 1000)) : null;
  const afkIsMe = state.afk?.playerId === state.playerId;

  const card = (seat: 0 | 1) => {
    const p = state.players[seat];
    const you = p !== undefined && p.id === state.playerId;
    const active = !over && p !== undefined && p.id === (sent && isPlayer ? state.players.find((q) => q.id !== state.playerId)?.id : turnPlayerId);
    const offline = p ? state.offlinePlayers.includes(p.id) : false;
    const afkHere = !over && afkSeconds !== null && state.afk?.playerId === p?.id;
    const tag = offline ? 'Offline' : afkHere ? `Move in ${afkSeconds}s` : you ? 'You' : active ? 'To move' : '';
    return { name: p?.username ?? '…', disc: discOfSeat(seat), tag, active, offline, emphasis: active && !offline };
  };

  return (
    <>
      {state.rules === 'server_newer' ? (
        <div className="c4-banner" data-tone="warn" role="status">This game server uses newer rules than this page. Moves are checked by the server only.</div>
      ) : null}
      {!state.connected ? <div className="c4-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null}

      <PlayersRow players={[card(0), card(1)]} />
      <TurnLine disc={over ? null : turnShown} text={turnText} mine={turnMine} />

      <Board
        rows={state.dims.rows}
        cols={state.dims.cols}
        cells={state.shown}
        playable={playable}
        winningCells={winningCells}
        lastMove={state.pending?.index !== undefined && state.pending.index >= 0 ? state.pending.index : state.lastMove}
        drop={state.drop}
        pendingIndex={state.pending && state.pending.index >= 0 ? state.pending.index : null}
        ghost={myTurn && !sent ? mine : null}
        mirrored={mirrored}
        onDrop={actions.play}
      />

      {afkIsMe && afkSeconds !== null && !over ? (
        <div className="c4-banner" data-tone="warn" role="status"><span>Drop a disc within {afkSeconds}s or you forfeit.</span></div>
      ) : null}
      {state.offlinePlayers.some((id) => id !== state.playerId) && !over ? (
        <div className="c4-banner" data-tone="warn" role="status">Your opponent disconnected. They have a minute to come back.</div>
      ) : null}
      {state.notice ? (
        <div className="c4-banner" data-tone="err" role="alert">
          <span>{state.notice}</span>
          <button type="button" onClick={actions.dismissNotice} aria-label="Dismiss message">OK</button>
        </div>
      ) : null}

      {over ? (
        <section className="c4-card c4-result" data-verdict={verdict ?? undefined} role="status">
          <h2>
            {verdict === 'win' ? 'You won' : verdict === 'lose' ? 'You lost' : verdict === 'draw' ? 'It’s a draw' : state.outcome?.winnerId ? `${nameOf(state, state.outcome.winnerId)} won` : 'Game over'}
          </h2>
          <p className="c4-muted">{reasonText(state)}</p>
          {actions.playAgain ? (
            <div className="c4-actions">
              <button type="button" className="c4-btn" data-variant="primary" onClick={actions.playAgain}>Play again</button>
              <a className="c4-btn" href="/games/connect4">Home</a>
            </div>
          ) : (
            <p className="c4-note">This match is finished. Return to the app to play again.</p>
          )}
        </section>
      ) : (
        <div className="c4-toolbar">
          <button type="button" className="c4-btn" data-size="sm" data-variant="ghost" aria-pressed={mirrored} onClick={toggleMirrored} title="Flip the board left to right">
            {mirrored ? 'Mirrored layout' : 'Mirror layout'}
          </button>
          {isPlayer ? (
            <div className="c4-toolbar-group">
              {confirmingResign ? (
                <>
                  <button type="button" className="c4-btn" data-size="sm" data-variant="danger" onClick={() => { setConfirmingResign(false); actions.resign(); }}>Yes, resign</button>
                  <button type="button" className="c4-btn" data-size="sm" onClick={() => setConfirmingResign(false)}>Keep playing</button>
                </>
              ) : (
                <button type="button" className="c4-btn" data-size="sm" onClick={() => setConfirmingResign(true)}>Resign</button>
              )}
            </div>
          ) : (
            <span className="c4-muted">Watching{state.spectators > 0 ? ` with ${state.spectators} ${state.spectators === 1 ? 'viewer' : 'viewers'}` : ''}</span>
          )}
        </div>
      )}
    </>
  );
}
