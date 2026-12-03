import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { createBot, getBots } from '@/lib/gaas/bot-service';
import { ALL_BOT_GAMES } from '@/lib/gaas/types';
import type { BotGameType } from '@/lib/gaas/types';

const VALID_GAMES: readonly BotGameType[] = ALL_BOT_GAMES;

// GET /api/v1/bots?game=chess
export async function GET(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const game = req.nextUrl.searchParams.get('game') as BotGameType | null;
    if (!game || !VALID_GAMES.includes(game)) {
      return NextResponse.json({ error: 'Valid game query param required' }, { status: 400 });
    }
    const bots = await getBots(ctx.tenant.id, game);
    return NextResponse.json({ bots });
  });
}

// POST /api/v1/bots
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => null);
    if (!body?.game || !VALID_GAMES.includes(body.game)) {
      return NextResponse.json({ error: 'Valid game required' }, { status: 400 });
    }
    if (!body?.name) {
      return NextResponse.json({ error: 'name required' }, { status: 400 });
    }
    if (!body?.playerId) {
      return NextResponse.json({ error: 'playerId required — must match an existing account in your system' }, { status: 400 });
    }
    if (!body?.displayName) {
      return NextResponse.json({ error: 'displayName required' }, { status: 400 });
    }
    if (!['algorithmic', 'learned'].includes(body.botType)) {
      return NextResponse.json({ error: 'botType must be algorithmic or learned' }, { status: 400 });
    }
    if (body.botType === 'algorithmic' && !['easy', 'medium', 'hard'].includes(body.difficulty)) {
      return NextResponse.json({ error: 'difficulty required for algorithmic bot' }, { status: 400 });
    }
    if (body.botType === 'learned' && ![3, 4, 5].includes(body.targetRating)) {
      return NextResponse.json({ error: 'targetRating must be 3, 4, or 5 for learned bot' }, { status: 400 });
    }

    const bot = await createBot(ctx.tenant.id, {
      game:               body.game,
      name:               body.name,
      playerId:           body.playerId,
      displayName:        body.displayName,
      botType:            body.botType,
      matchmakingWeight:  body.matchmakingWeight ?? 100,
      difficulty:         body.difficulty,
      targetRating:       body.targetRating,
      displayRating:      body.displayRating,
      retrainThreshold:   body.retrainThreshold ?? 50,
    });
    return NextResponse.json({ bot }, { status: 201 });
  });
}
