/**
 * Keeps the README's framework snippets honest. The framework glue (useReducer, Express, Angular signals) is thin,
 * so this runs the same logic without any framework installed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, findLegacyMove, initialState, legalMoves, status, type CkMove, type CkState } from '../src/index';
import { fromPicture } from './helpers';

type Action = { type: 'play'; move: CkMove } | { type: 'sync'; state: CkState };
function reducer(state: CkState, action: Action): CkState {
  if (action.type === 'sync') return action.state;
  const result = applyMove(state, action.move);
  return result.ok ? result.state : state;
}

test('react reducer: legal plays apply, illegal ones leave state alone, sync snaps back to the server', () => {
  let state = reducer(initialState(), { type: 'play', move: { from: 42, path: [35], captures: [] } });
  assert.equal(state.turn, 'black');
  const same = reducer(state, { type: 'play', move: { from: 42, path: [35], captures: [] } });
  assert.equal(same, state, 'a rejected play returns the very same state object');
  const server = initialState();
  state = reducer(state, { type: 'sync', state: server });
  assert.equal(state, server);
});

// README: Express handler, with the framework removed.
function handleMove(games: Map<string, CkState>, id: string, body: any) {
  const state = games.get(id);
  if (!state) return { code: 404 as const };
  const found = Array.isArray(body?.path) ? { ok: true as const, move: body } : findLegacyMove(state, body);
  if (!found.ok) return { code: 400 as const, json: { error: found.reason } };
  const result = applyMove(state, found.move);
  if (!result.ok) return { code: 400 as const, json: { error: result.reason } };
  games.set(id, result.state);
  return { code: 200 as const, json: { state: result.state, status: status(result.state), events: result.events } };
}

test('server handler: new and old move shapes both work, forged or junk bodies are rejected and never change state', () => {
  const games = new Map<string, CkState>([['g1', fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red')]]);
  const before = JSON.stringify(games.get('g1'));
  assert.equal(handleMove(games, 'nope', {}).code, 404);
  for (const body of [{ from: 42, path: [28], captures: [35, 1] }, { from: 42, to: 28, captures: [35, 1] }, { from: 42, to: 28 }, null, undefined, 5, 'x', {}, { path: 'x' }]) {
    assert.equal(handleMove(games, 'g1', body).code, 400, JSON.stringify(body));
  }
  assert.equal(JSON.stringify(games.get('g1')), before, 'nothing changed after rejections');

  const old = handleMove(games, 'g1', { from: 42, to: 28, captures: [35] });
  assert.equal(old.code, 200);
  assert.equal(games.get('g1')!.board[35], null);

  const games2 = new Map<string, CkState>([['g2', initialState()]]);
  assert.equal(handleMove(games2, 'g2', { from: 42, path: [35], captures: [] }).code, 200);
});

test('tap to move: highlight targets, then pick the moves ending on the tapped square', () => {
  const s = fromPicture(['.b......', '........', '........', '..b.b...', '........', '..b.b...', '...r....', '........'], 'red');
  const options = legalMoves(s, 51);
  assert.deepEqual(options.map((m) => m.path[m.path.length - 1]), [19, 19]);
  const chosen = options.filter((m) => m.path[m.path.length - 1] === 19);
  assert.equal(chosen.length, 2, 'two routes end on the tapped square, so the player is asked which one');
  const quiet = legalMoves(initialState(), 42);
  assert.equal(quiet.filter((m) => m.path[m.path.length - 1] === 35).length, 1);
});

test('instant move with snap-back: local move first, then the server state wins', () => {
  const server = initialState();
  let local = initialState();
  const move = legalMoves(local, 42)[0]!;
  const optimistic = applyMove(local, move);
  assert.ok(optimistic.ok);
  if (optimistic.ok) local = optimistic.state;
  assert.equal(local.turn, 'black', 'shown at once');
  local = server; // the server refused it, so the client takes the server's state
  assert.equal(local.turn, 'red');
});

test('a client and a server holding the same state agree on every move of a whole game', () => {
  let client = initialState();
  let server = initialState();
  for (let i = 0; i < 80 && !status(server).over; i++) {
    const move = legalMoves(client)[i % legalMoves(client).length]!;
    const a = applyMove(client, move);
    const b = applyMove(server, move);
    assert.deepEqual(a, b);
    if (a.ok && b.ok) { client = a.state; server = b.state; }
  }
  assert.deepEqual(client, server);
});
