/**
 * Chess minimax worker.
 * Receives { fen, depth } via parentPort, replies with { move: string | null }.
 * Runs in a worker thread so the main event loop is never blocked.
 */

const { workerData, parentPort } = require('worker_threads');
const { Chess } = require('chess.js');

const PIECE_VALUES: Record<string, number> = {
  p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000,
};

function evaluate(chess: any): number {
  let score = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      score += sq.color === 'w' ? PIECE_VALUES[sq.type] : -PIECE_VALUES[sq.type];
    }
  }
  return score;
}

function minimax(chess: any, depth: number, alpha: number, beta: number, maximising: boolean): number {
  if (depth === 0 || chess.isGameOver()) return evaluate(chess);
  const moves = chess.moves({ verbose: true });
  if (maximising) {
    let best = -Infinity;
    for (const m of moves) {
      chess.move(m);
      best = Math.max(best, minimax(chess, depth - 1, alpha, beta, false));
      chess.undo();
      alpha = Math.max(alpha, best);
      if (beta <= alpha) break;
    }
    return best;
  } else {
    let best = Infinity;
    for (const m of moves) {
      chess.move(m);
      best = Math.min(best, minimax(chess, depth - 1, alpha, beta, true));
      chess.undo();
      beta = Math.min(beta, best);
      if (beta <= alpha) break;
    }
    return best;
  }
}

function bestMove(fen: string, depth: number): string | null {
  const chess = new Chess(fen);
  const moves = chess.moves({ verbose: true });
  if (!moves.length) return null;

  const isWhite = chess.turn() === 'w';
  let best = moves[0], bestVal = -Infinity;

  for (const m of moves) {
    chess.move(m);
    const val = minimax(chess, depth - 1, -Infinity, Infinity, !isWhite);
    chess.undo();
    const score = isWhite ? val : -val;
    if (score > bestVal) { bestVal = score; best = m; }
  }
  return best.san;
}

parentPort!.postMessage({ move: bestMove(workerData.fen, workerData.depth) });
