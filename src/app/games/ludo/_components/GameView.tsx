import { RULES_VERSION } from '@beta-gamer/ludo';
import { COLOR_HEX } from '../_lib/board';
import { afkCountdown, canRoll, legalMoves, nameOf, rollBlocker, turnPlayerId } from '../_lib/machine';
import type { ClientState } from '../_lib/machine';
import { countdownText, lastEventText, limitsText, resultDetail, statusLine, waitingText } from '../_lib/view';
import { Board } from './Board';
import { Die } from './Die';
import { LUDO_CSS } from './styles';

/** What the page can do. LudoSession implements all of these. */
export interface GameActions {
  roll(): void;
  move(tokenId: string): void;
  leaveQueue(): void;
  findMatch(): void;
  retryJoin(): void;
  dismissNotice(): void;
}

export function Page({ children }: { children: React.ReactNode }) {
  return (
    <main className="ludo-root">
      <style>{LUDO_CSS}</style>
      <div className="ludo-shell">{children}</div>
    </main>
  );
}

function Spinner() {
  return <div className="ludo-spinner" role="status" aria-label="Loading" />;
}

/**
 * Everything the page shows for a given client state. Pure: no socket and no clock in here (`now` is passed in),
 * so it renders from any state, which is how the page is tested without a server.
 */
export function GameView({ state, actions, now = 0 }: { state: ClientState; actions: GameActions; now?: number }) {
  if (state.fatal) {
    return (
      <section className="ludo-card ludo-center" role="alert">
        <h2>Can’t continue</h2>
        <p>{state.fatal.message}</p>
      </section>
    );
  }
  if (state.phase === 'connecting') {
    return (
      <section className="ludo-card ludo-center">
        <Spinner />
        <p className="ludo-sub">{state.connected ? 'Checking for a match in progress…' : 'Connecting…'}</p>
      </section>
    );
  }
  if (state.phase === 'waiting') return <Waiting state={state} actions={actions} />;
  return <Match state={state} actions={actions} now={now} />;
}

function Waiting({ state, actions }: { state: ClientState; actions: GameActions }) {
  const text = waitingText(state);
  const w = state.waiting;
  return (
    <section className="ludo-card ludo-center" aria-live="polite">
      {w?.kind === 'left' || (w?.kind === 'join' && w.joinProblem && w.joinProblem !== 'not_found') ? null : <Spinner />}
      <h2>{text.title}</h2>
      <p className="ludo-sub">{text.body}</p>
      {state.connected ? null : <div className="ludo-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div>}
      <div className="ludo-row" style={{ justifyContent: 'center' }}>
        {w?.kind === 'queue' ? <button type="button" className="ludo-btn" onClick={actions.leaveQueue}>Leave the queue</button> : null}
        {w?.kind === 'left' ? <button type="button" className="ludo-btn" data-variant="primary" onClick={actions.findMatch}>Find a match</button> : null}
        {w?.kind === 'join' && w.joinProblem ? <button type="button" className="ludo-btn" onClick={actions.retryJoin}>Try again</button> : null}
      </div>
    </section>
  );
}

function Match({ state, actions, now }: { state: ClientState; actions: GameActions; now: number }) {
  const shown = state.shown;
  const confirmed = state.confirmed;
  if (!shown || !confirmed) return <section className="ludo-card ludo-center"><Spinner /></section>;

  const status = statusLine(state);
  const movable = legalMoves(state);
  const turnId = turnPlayerId(state);
  // Counted on this device from the server's deadline; the server's own warning event is only the fallback.
  const countdown = afkCountdown(state, now);
  const die = confirmed.dice ?? state.lastRoll?.dice ?? null;
  const blocked = rollBlocker(state);
  const last = lastEventText(state);

  return (
    <>
      <div className="ludo-players" aria-label="Players">
        {confirmed.players.map((p) => {
          const offline = state.offlinePlayers.includes(p.id);
          return (
            <div key={p.id} className="ludo-player" data-turn={turnId === p.id && state.phase === 'playing' ? 'true' : undefined} data-offline={offline ? 'true' : undefined}>
              <span className="ludo-dot" style={{ background: COLOR_HEX[p.color].main }} aria-hidden="true" />
              <span>{nameOf(state, p.id)}{p.id === state.playerId ? ' (you)' : ''}</span>
              {p.rank !== undefined ? <span className="ludo-rank">#{p.rank}</span> : null}
              {offline ? <span className="ludo-rank">offline</span> : null}
            </div>
          );
        })}
      </div>

      {!state.connected ? <div className="ludo-banner" data-tone="warn" role="status">Connection lost. Reconnecting…</div> : null}
      {state.rulesRelation === 'server_newer' ? (
        <div className="ludo-banner" data-tone="warn" role="status">The server uses newer rules than this page, so moves are not checked here; the server decides.</div>
      ) : null}
      {state.notice ? (
        <div className="ludo-banner" data-tone="warn" role="status">
          <span>{state.notice}</span>
          <button type="button" onClick={actions.dismissNotice}>Dismiss</button>
        </div>
      ) : null}
      {countdown && state.phase === 'playing' ? (
        <>
          {countdown.fraction !== null ? (
            <div className="ludo-clock" role="progressbar" aria-label={`Time left for ${nameOf(state, countdown.playerId) || 'the current player'}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(countdown.fraction * 100)}>
              <div className="ludo-clock-fill" data-warning={countdown.warning ? 'true' : undefined} style={{ width: `${Math.round(countdown.fraction * 100)}%` }} />
            </div>
          ) : null}
          {countdown.warning ? (
            <div className="ludo-banner" data-tone="err" role="alert">{countdownText(state, countdown)}</div>
          ) : null}
        </>
      ) : null}

      <div className="ludo-boardwrap">
        <Board
          state={shown}
          rules={state.rules}
          movable={movable}
          onToken={actions.move}
          pendingTokenId={state.pending?.kind === 'move' ? state.pending.tokenId : null}
        />
      </div>

      <div className="ludo-controls">
        <Die value={die} />
        {state.role === 'player' && state.phase === 'playing' ? (
          <button type="button" className="ludo-btn" data-variant="primary" onClick={actions.roll} disabled={!canRoll(state)} title={blocked ?? 'Roll the die'}>
            Roll
          </button>
        ) : null}
      </div>
      <div className="ludo-status" data-tone={status.tone} aria-live="polite">{status.text}</div>
      <div className="ludo-last" aria-live="polite">{last}</div>

      {state.phase === 'over' ? (
        <section className="ludo-card ludo-center">
          <h2>{status.text}</h2>
          <p className="ludo-sub">{resultDetail(state)}</p>
        </section>
      ) : null}

      <RulesCheck state={state} />
    </>
  );
}

/** The testing aid: is the shared package agreeing with the server? */
function RulesCheck({ state }: { state: ClientState }) {
  const a = state.agreement;
  return (
    <details className="ludo-card ludo-panel" open={a.disagreed > 0 ? true : undefined}>
      <summary>Rules check: package vs server {a.disagreed > 0 ? <span className="ludo-bad">({a.disagreed} mismatch)</span> : <span className="ludo-good">({a.agreed} agree)</span>}</summary>
      <dl>
        <dt>Checks that agreed</dt><dd>{a.agreed}</dd>
        <dt>Mismatches</dt><dd className={a.disagreed ? 'ludo-bad' : undefined}>{a.disagreed}</dd>
        <dt>Last mismatch</dt><dd>{a.last ?? 'none'}</dd>
        <dt>Local move checks</dt><dd>{state.prediction ? 'on (the package decides before a click is sent)' : 'off (server rules are newer)'}</dd>
        <dt>Package rules version</dt><dd>{RULES_VERSION}</dd>
        <dt>Turn limits (server)</dt><dd>{limitsText(state)}</dd>
        <dt>Clock</dt><dd>{state.clock ? `${state.clock.action} for ${nameOf(state, state.clock.playerId) || state.clock.playerId}` : state.afk ? 'from the server warning only' : 'none running'}</dd>
        <dt>Server animation step</dt><dd>{state.step ?? 'none yet'}</dd>
        <dt>Room</dt><dd>{state.roomId ?? '—'}</dd>
        <dt>Your colour</dt><dd>{state.color ?? '—'}</dd>
        {state.outcome ? (<><dt>Game ended because</dt><dd>{state.outcome.reason}</dd></>) : null}
        <dt>Move in flight</dt><dd>{state.pending ? (state.pending.kind === 'move' ? `move ${state.pending.tokenId}` : 'roll') : 'none'}</dd>
      </dl>
    </details>
  );
}
