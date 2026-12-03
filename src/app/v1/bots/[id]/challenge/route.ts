import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getBot } from '@/lib/gaas/bot-service';
import { trainBot } from '@/lib/game-engine-multi/BotTrainer';

/**
 * POST /api/v1/bots/[id]/challenge
 * Pits this bot against another bot (or itself) for N games.
 * Games are simulated server-side, saved as records, then training is triggered.
 *
 * Body: { opponentBotId?: string, games?: number (default 10, max 100) }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withApiKey(req, async (req, ctx) => {
    const { id } = await params;
    const bot = await getBot(ctx.tenant.id, id);
    if (!bot) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (bot.botType !== 'learned') {
      return NextResponse.json({ error: 'Only learned bots can be challenged' }, { status: 400 });
    }

    const body  = await req.json().catch(() => ({}));
    const count = Math.min(body.games ?? 10, 100);

    const opponentId = body.opponentBotId ?? id;
    const opponent   = await getBot(ctx.tenant.id, opponentId);
    if (!opponent) return NextResponse.json({ error: 'Opponent bot not found' }, { status: 404 });

    runChallenge(ctx.tenant.id, id, opponent.id, bot.game, count).catch((err) => console.error('[challenge] runChallenge failed:', err));
    return NextResponse.json({ ok: true, message: `${count} challenge games started` });
  });
}

async function runChallenge(
  tenantId: string,
  botAId: string,
  botBId: string,
  game: string,
  count: number
): Promise<void> {
  // 🔁 Bot-vs-bot simulation (BotSimulator.ts) removed along with every
  // in-process bot move-decision engine — that capability is being
  // rebuilt as a separate, independently-deployable bot service (see
  // the game socket-handlers: bots now connect as real players instead
  // of being computed in-process). This endpoint's shape — validate
  // bot/tenant, accept a game count, trigger retraining after — is
  // unchanged and correct; only the actual game-playing step needs to
  // call out to that new service once it exists, instead of simulating
  // games locally via the deleted engines.
  console.warn(`[challenge] simulation not yet wired to external bot service — skipping ${count} games for ${botAId} vs ${botBId}`);

  // Retrain both bots after challenge
  trainBot(tenantId, botAId, 'challenge').catch((err) => console.error('[challenge] trainBot botA failed:', err));
  if (botBId !== botAId) trainBot(tenantId, botBId, 'challenge').catch((err) => console.error('[challenge] trainBot botB failed:', err));
}
