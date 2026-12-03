import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getSessionById } from '@/lib/gaas/service';

// GET /api/v1/sessions/:id
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const game = req.nextUrl.searchParams.get('game') as import('@/lib/gaas/types').GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (_, ctx) => {
    const session = await getSessionById(id, game);

    if (!session || session.tenantId !== ctx.tenant.id) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    return NextResponse.json(session);
  });
}
