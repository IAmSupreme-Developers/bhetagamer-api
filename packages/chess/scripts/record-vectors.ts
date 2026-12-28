// Records vectors/chess.json from the package itself. The file is then FROZEN: test/vectors.test.ts replays it, so any later change of
// behaviour shows up as a failing vector. The independent checks live in test/moves.test.ts (perft) and test/original.test.ts.
import { writeFileSync, mkdirSync } from 'node:fs';
import { Chess } from 'chess.js';
import { buildMatchRecord, resolveChessConfig, tryMove, START_FEN, RULES_VERSION } from '../src/index';
import type { ChessAction } from '../src/index';

let x = 20261228;
const rnd = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };

const configs: any[] = [undefined, {}, { initialMs: 180000, incrementMs: 2000 }, { maxAutoMoves: 3, repetition: true, afk: { warnMs: 20000, timeoutMs: 30000 } },
  { initialMs: 1, incrementMs: 1e9, maxAutoMoves: 99, afk: { timeoutMs: 1, warnMs: 1e9 } }, { initialMs: 'x', afk: 'y' }, 'junk', null];
const shared = [null, { timeoutMs: 40000, warnMs: 30000 }, { timeoutMs: 0, warnMs: 0 }];
const config: any[] = [];
for (const c of configs) for (const s of shared) config.push({ gameRules: c ?? null, shared: s, expect: resolveChessConfig(c, s as never) });

const moves: any[] = [];
const inputs: any[] = ['e4', 'e5', 'Nf3', 'O-O', 'Qh9', '', '--', null, { from: 'e2', to: 'e4' }, { from: 'e2', to: 'e5' }, { from: 'a7', to: 'a8', promotion: 'q' }];
for (let g = 0; g < 14; g++) {
  const c = new Chess(); let fen = START_FEN;
  for (let ply = 0; ply < 18 && !c.isGameOver(); ply++) {
    for (const input of inputs.slice(0, 5 + (ply % 6))) moves.push({ fen, input, expect: tryMove(fen, input) });
    const list = c.moves(); const san = list[Math.floor(rnd() * list.length)]!;
    c.move(san); fen = c.fen();
  }
}
for (const [fen, input] of [['k7/8/8/1Q6/8/8/8/7K w - - 0 1', 'Qb6'], ['7k/8/8/8/8/8/6K1/7r w - - 0 1', 'Kxh1'], ['7k/8/8/8/8/8/1R6/K7 w - - 99 80', 'Rb3'], ['7k/P7/8/8/8/8/8/K7 w - - 0 1', { from: 'a7', to: 'a8', promotion: 'q' }]] as any[]) {
  moves.push({ fen, input, expect: tryMove(fen, input) });
}

const records: any[] = [];
for (let seed = 1; seed <= 24; seed++) {
  const cfg = seed % 2 ? { initialMs: 90000, incrementMs: 1000, repetition: seed % 3 === 0 } : undefined;
  const c = new Chess(); const actions: ChessAction[] = [];
  for (let ply = 0; ply < 40 && !c.isGameOver(); ply++) {
    const r = rnd();
    if (r < 0.02) { actions.push({ type: 'resign', color: c.turn() === 'w' ? 'white' : 'black' }); break; }
    if (r < 0.04) { actions.push({ type: 'timeout' }); break; }
    const list = c.moves(); const san = list[Math.floor(rnd() * list.length)]!; c.move(san);
    actions.push({ type: 'move', move: san, elapsedMs: Math.floor(rnd() * 15000) });
  }
  records.push({ setup: { config: cfg }, moves: actions, expect: buildMatchRecord({ config: cfg }, actions) });
}
records.push({ setup: {}, moves: [{ type: 'move', move: 'e4', elapsedMs: 5 }, { type: 'move', move: 'e4', elapsedMs: 5 }], expect: buildMatchRecord({}, [{ type: 'move', move: 'e4', elapsedMs: 5 }, { type: 'move', move: 'e4', elapsedMs: 5 }]) });

mkdirSync(new URL('../vectors/', import.meta.url), { recursive: true });
writeFileSync(new URL('../vectors/chess.json', import.meta.url), JSON.stringify({ game: 'chess', rulesVersion: RULES_VERSION, config, moves, records }));
console.log(`vectors: ${config.length} configs, ${moves.length} moves, ${records.length} records`);
