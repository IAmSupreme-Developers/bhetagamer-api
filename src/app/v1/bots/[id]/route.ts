import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getBot, updateBot, deleteBot } from '@/lib/gaas/bot-service';

// GET /api/v1/bots/[id]
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withApiKey(req, async (req, ctx) => {
    const { id } = await params;
    const bot = await getBot(ctx.tenant.id, id);
    if (!bot) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json({ bot });
  });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withApiKey(req, async (req, ctx) => {
    const { id } = await params;
    const body = await req.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
    await updateBot(ctx.tenant.id, id, body);
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withApiKey(req, async (req, ctx) => {
    const { id } = await params;
    await deleteBot(ctx.tenant.id, id);
    return NextResponse.json({ ok: true });
  });
}
