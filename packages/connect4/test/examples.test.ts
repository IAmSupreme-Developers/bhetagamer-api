/**
 * Keeps the README's framework snippets honest. The framework glue (useReducer, Express, Angular signals)
 * is thin, so this runs the same logic without any framework installed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, initialState, legalColumns, status, type C4State } from '../src/index';

// README: React reducer.
type Action = { type: 'drop'; column: number } | { type: 'sync'; state: C4State };
function reducer(state: C4State, action: Action): C4State {
  if (action.type === 'sync') return action.state;
  const result = applyMove(state, { column: action.column });
  return result.ok ? result.state : state;
}

test('react reducer: drops apply, bad drops leave state alone, sync snaps back to the server', () => {
  let state = reducer(initialState(), { type: 'drop', column: 3 });
  assert.equal(state.board[38], 'red');
  const same = reducer(state, { type: 'drop', column: 99 });
  assert.equal(same, state, 'a rejected drop returns the very same state object');
  const server: C4State = initialState();
  state = reducer(state, { type: 'sync', state: server });
  assert.equal(state, server);
  assert.deepEqual(legalColumns(state), [0, 1, 2, 3, 4, 5, 6]);
});

// README: Express handler, with the framework removed.
function handleMove(games: Map<string, C4State>, id: string, body: unknown) {
  const state = games.get(id);
  if (!state) return { code: 404 as const };
  const result = applyMove(state, body as never);   // same call as the README: the body is passed straight in
  if (!result.ok) return { code: 400 as const, json: { error: result.reason } };
  games.set(id, result.state);
  return { code: 200 as const, json: { state: result.state, status: status(result.state), dropped: result.events[0] } };
}

test('server handler: untrusted bodies are rejected, not thrown, and state only changes on success', () => {
  const games = new Map<string, C4State>([['g1', initialState()]]);
  assert.equal(handleMove(games, 'nope', { column: 1 }).code, 404);
  for (const body of [{ column: -1 }, { column: '2' }, {}, null, undefined, 5, { column: 1.5 }]) {
    const r = handleMove(games, 'g1', body);
    assert.equal(r.code, 400, JSON.stringify(body));
  }
  assert.deepEqual(games.get('g1'), initialState(), 'nothing changed after rejections');
  const ok = handleMove(games, 'g1', { column: 2 });
  assert.equal(ok.code, 200);
  assert.equal((ok as { json: { dropped: { index: number } } }).json.dropped.index, landingIndex(2));
});
function landingIndex(column: number): number { return 5 * 7 + column; }

test('instant move with snap-back: local move first, then the server state wins', () => {
  const server = initialState();
  let local = initialState();
  const optimistic = applyMove(local, { column: 4 });
  assert.ok(optimistic.ok);
  if (optimistic.ok) local = optimistic.state;
  assert.equal(local.board[39], 'red', 'shown at once');
  // The server rejected it (say a timeout), so the client replaces its state with the server's.
  local = server;
  assert.equal(local.board[39], null);
});

test('a client and a server holding the same state agree on every move of a whole game', () => {
  let client = initialState();
  let server = initialState();
  const columns = [3, 3, 2, 4, 1, 5, 0, 6, 3, 2, 2, 4, 4, 1];
  for (const column of columns) {
    if (status(server).over) break;
    const a = applyMove(client, { column });
    const b = applyMove(server, { column });
    assert.deepEqual(a, b);
    if (a.ok && b.ok) { client = a.state; server = b.state; }
  }
  assert.deepEqual(client, server);
});
