'use client';

import { useEffect, useState } from 'react';
import { ARC_CSS } from './styles';
import { Range } from './Range';
import type { Controller } from '../_lib/controller';
import { ClientState, isMyTurn, myIndex, nameOf, reasonText, verdictFor } from '../_lib/machine';

export type GameActions = Pick<Controller, 'ready' | 'shoot' | 'leaveQueue' | 'findMatch' | 'retryJoin' | 'dismissNotice'>;

/** Re-renders four times a second while `active`, for countdowns. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

export function Page({ children }: { children: React.ReactNode }) {
  return (
    <main className="arc-root">
      <style>{ARC_CSS}</style>
      <div className="arc-shell">{children}</div>
    </main>
  );
}

function Spinner() {
  return <div className="arc-spinner" role="status" aria-label="Loading" />;
}

function Closed({ message }: { message: string }) {
  return (
    <section className="arc-card arc-center" role="alert">
      <h2>Can’t open this game</h2>
      <p>{message}</p>
    </section>
  );
}

function Connecting({ connected }: { connected: boolean }) {
  return (
    <section className="arc-card arc-center">
      <Spinner />
      <p>{connected ? 'Checking for a game in progress…' : 'Connecting…'}</p>
    </section>
  );
}

function Waiting({ state, actions }: { state: ClientState; actions: GameActions }) {
  const w = state.waiting;
  const [copied, setCopied] = useState(false);
  if (!w) return null;

  const offline = !state.connected ? <div className="arc-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null;

  if (w.kind === 'queue') {
    return (
      <>
        {offline}
        <section className="arc-card arc-center">
          <Spinner />
          <h2>Finding an opponent…</h2>
          <p className="arc-sub">This usually takes a few seconds. Keep this page open.</p>
          <button type="button" className="arc-btn" onClick={actions.leaveQueue}>Leave queue</button>
        </section>
      </>
    );
  }
  if (w.kind === 'left') {
    return (
      <section className="arc-card arc-center">
        <h2>You left the queue</h2>
        <button type="button" className="arc-btn" data-variant="primary" onClick={actions.findMatch}>Find a match</button>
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
        <section className="arc-card arc-center">
          <h2>Waiting for your friend</h2>
          <p className="arc-sub">Share this room code. The game starts when they join.</p>
          <div className="arc-code" aria-label={`Room code ${code.split('').join(' ')}`}>{code}</div>
          <button type="button" className="arc-btn" onClick={copy}>{copied ? 'Copied' : 'Copy code'}</button>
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
        <section className="arc-card arc-center">
          {text ? (
            <>
              <h2>Can’t join this room</h2>
              <p role="alert">{text}</p>
            </>
          ) : (
            <>
              <Spinner />
              <h2>Joining room {w.roomCode}…</h2>
              <p className="arc-sub">{problem === 'not_found' ? 'Waiting for the host to open the room…' : 'One moment.'}</p>
              {problem === 'not_found' ? <button type="button" className="arc-btn" onClick={actions.retryJoin}>Try again now</button> : null}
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
      <section className="arc-card arc-center">
        <Spinner />
        <h2>You’re in</h2>
        <p className="arc-sub">Waiting for the organiser to start the match.</p>
      </section>
    </>
  );
}

/** Everything the page shows for a given client state. Pure: no socket in here, so it renders from any state. */
export function GameView({ state, actions, title = 'Archery' }: { state: ClientState; actions: GameActions; title?: string }) {
  return (
    <Page>
      <h1 className="arc-title">{title}</h1>
      {state.fatal ? <Closed message={state.fatal.message} /> : null}
      {!state.fatal && state.phase === 'connecting' ? <Connecting connected={state.connected} /> : null}
      {!state.fatal && state.phase === 'waiting' ? <Waiting state={state} actions={actions} /> : null}
      {!state.fatal && (state.phase === 'playing' || state.phase === 'over') && state.match ? <Match state={state} actions={actions} /> : null}
      {state.phase === 'closed' && !state.fatal ? <Closed message="This match is no longer available." /> : null}
    </Page>
  );
}

function Scoreboard({ state }: { state: ClientState }) {
  const m = state.match!;
  const shootOut = m.end >= m.config.ends;
  const label = m.phase === 'resolved' ? 'Final' : shootOut ? `Shoot-out ${m.end - m.config.ends + 1}` : `End ${m.end + 1} of ${m.config.ends}`;
  const rows = m.endHistory;
  return (
    <section className="arc-card">
      <div className="arc-score">
        {[0, 1].map((i) => {
          const id = m.players[i as 0 | 1];
          const active = m.phase !== 'resolved' && m.turn === i;
          const off = state.offlinePlayers.includes(id);
          return (
            <div key={id} className="arc-pl" data-active={active} data-offline={off ? 'true' : undefined} style={i === 1 ? { gridColumn: 3 } : undefined}>
              <b>{nameOf(state, id)}{id === state.playerId ? ' (you)' : ''}</b>
              <span className="arc-pts">{m.scores[i as 0 | 1]}</span>
              <div className="arc-help">{off ? 'Offline' : m.autoShots[i as 0 | 1] > 0 ? `${m.autoShots[i as 0 | 1]} missed in a row (limit ${m.config.maxAutoShots})` : active ? 'Shooting' : '\u00a0'}</div>
            </div>
          );
        })}
        <div className="arc-mid" style={{ gridColumn: 2, gridRow: 1 }}>{label}</div>
      </div>
      {rows.length > 0 ? (
        <table className="arc-ends"><thead><tr><th>End</th><th>{nameOf(state, m.players[0])}</th><th>{nameOf(state, m.players[1])}</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}><td>{i + 1}</td><td>{r[0]}</td><td>{r[1]}</td></tr>)}</tbody></table>
      ) : null}
    </section>
  );
}

function Match({ state, actions }: { state: ClientState; actions: GameActions }) {
  const m = state.match!;
  const now = useNow(m.phase !== 'resolved');
  const verdict = verdictFor(state);
  const over = state.phase === 'over' || m.phase === 'resolved';
  return (
    <>
      {!state.connected ? <div className="arc-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null}
      {state.notice ? <div className="arc-banner" data-tone="err" role="alert"><span>{state.notice}</span><button type="button" onClick={actions.dismissNotice}>Dismiss</button></div> : null}
      <Scoreboard state={state} />
      <Range state={state} now={now} onReady={actions.ready} onShoot={actions.shoot} />
      {over ? (
        <section className="arc-card arc-result" data-verdict={verdict} role="status">
          <h2>{verdict === 'win' ? 'You win!' : verdict === 'lose' ? 'You lose' : verdict === 'draw' ? 'Draw' : state.outcome?.winnerId ? `${nameOf(state, state.outcome.winnerId)} wins` : 'Match over'}</h2>
          <p className="arc-sub">{reasonText(state.outcome?.reason ?? (m.endReason === 'forfeit' ? 'forfeit' : m.endReason === 'safety' ? 'draw' : 'game_over'))}</p>
        </section>
      ) : null}
      {state.spectators > 0 ? <p className="arc-help" style={{ textAlign: 'center' }}>{state.spectators} watching</p> : null}
    </>
  );
}
