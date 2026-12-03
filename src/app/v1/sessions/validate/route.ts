import { NextRequest, NextResponse } from 'next/server';
import { getSessionById, verifySessionTokenAllowExpired } from '@/lib/gaas/service';

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token');
  if (!token) return NextResponse.json({ error: 'Missing token' }, { status: 400 });

  // Signature must be valid even though we allow an expired `exp` claim —
  // see verifySessionTokenAllowExpired for why.
  const payload = verifySessionTokenAllowExpired(token);
  if (!payload?.sessionId) {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
  }

  const session = await getSessionById(payload.sessionId, payload.game).catch(() => null);
  if (!session) return NextResponse.json({ status: 'not_found', game: payload.game }, { status: 404 });

  let fen: string | undefined;
  if (session.status === 'ended') {
    fen = (session.result as any)?.fen;
    if (!fen && session.result?.pgn) {
      try {
        const { Chess } = await import('chess.js');
        const chess = new Chess();
        chess.loadPgn(session.result.pgn);
        fen = chess.fen();
      } catch { /* leave fen undefined */ }
    }
  }

  return NextResponse.json({ status: session.status, game: session.game, result: session.result, fen });
}
