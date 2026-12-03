import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getBot } from '@/lib/gaas/bot-service';
import { trainBot } from '@/lib/game-engine-multi/BotTrainer';
import type { TrainingTrigger } from '@/lib/gaas/types';

// POST /api/v1/bots/[id]/train
// Body: { trigger?: 'manual' | 'pgn_import', pgn?: string }
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withApiKey(req, async (req, ctx) => {
    const { id } = await params;
    const bot = await getBot(ctx.tenant.id, id);
    if (!bot) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (bot.botType !== 'learned') {
      return NextResponse.json({ error: 'Only learned bots can be trained' }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const trigger: TrainingTrigger = body.trigger === 'pgn_import' ? 'pgn_import' : 'manual';

    if (body.pgn && typeof body.pgn === 'string') {
      await importPgnRecords(ctx.tenant.id, id, bot.game, body.pgn);
    }

    trainBot(ctx.tenant.id, id, trigger).catch((err) => console.error('[train] background training failed:', err));
    return NextResponse.json({ ok: true, message: 'Training started' });
  });
}

async function importPgnRecords(
  tenantId: string,
  botId: string,
  game: string,
  pgn: string
): Promise<void> {
  if (game !== 'chess') return; // PGN is chess-only for now

  const { saveGameRecord } = await import('@/lib/gaas/bot-service');
  // Split multi-game PGN by [Event tag
  const games = pgn.split(/(?=\[Event )/).filter(Boolean);

  for (const gameText of games) {
    const movesMatch = gameText.match(/\n\n([\s\S]+)$/);
    if (!movesMatch) continue;
    const moves = movesMatch[1]
      .replace(/\{[^}]*\}/g, '')       // strip comments
      .replace(/\d+\./g, '')            // strip move numbers
      .replace(/\s+/g, ' ').trim()
      .split(' ').filter(Boolean)
      .filter(m => !['1-0','0-1','1/2-1/2','*'].includes(m));

    const resultMatch = gameText.match(/\[Result "([^"]+)"\]/);
    const winner = resultMatch?.[1] === '1-0' ? 'white'
                 : resultMatch?.[1] === '0-1' ? 'black'
                 : null;

    const trainPlayers = [{ id: 'white', displayName: 'White' }, { id: 'black', displayName: 'Black' }];

    await saveGameRecord(tenantId, 'chess', {
      sessionId: `pgn_import_${botId}_${Date.now()}`,
      players:   trainPlayers,
      moves,
      result:    {
        winnerGroupId: winner ?? undefined,
        reason:        'game_over' as any,
        duration:      0,
        groups:        trainPlayers.map(p => ({ id: p.id, players: [p], won: winner ? p.id === winner : false })),
        winner:        winner ?? null,
        pgn:           gameText,
      },
    });
  }
}
