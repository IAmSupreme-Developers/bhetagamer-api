import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getSessionById, activateSession } from '@/lib/gaas/service';
import type { GameType } from '@/lib/gaas/types';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (_, ctx) => {
    const session = await getSessionById(id, game);
    if (!session || session.tenantId !== ctx.tenant.id) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }
    if (session.status !== 'pending') {
      return NextResponse.json({ error: 'Session is not pending' }, { status: 409 });
    }

    await activateSession(id, game);

    return NextResponse.json({ status: 'active', sessionId: id });
  });
}
