import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { createSession } from '@/lib/gaas/service';
import { verifyIntegrity } from '@/lib/gaas/integrity';
import { dispatchWebhook } from '@/lib/gaas/events';
import { resolveMatchConfig, resolveAfkConfig } from '@/lib/games/shared/game-configs';
import { ALL_GAMES } from '@/lib/gaas/types';
import type { GameType, SessionMode, MatchType, IntegrityPlatform } from '@/lib/gaas/types';

const VALID_GAMES:      readonly GameType[] = ALL_GAMES;
const VALID_MODES:      SessionMode[] = ['live', 'test', 'training'];
const VALID_MATCHTYPES: MatchType[]   = ['matchmaking', 'private', 'bot', 'hosted'];
const SINGLE_PLAYER:    GameType[]    = ['subway-runner'];

// POST /api/v1/sessions
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => null);

    if (!body?.game) {
      return NextResponse.json({ error: 'game is required' }, { status: 400 });
    }
    if (!VALID_GAMES.includes(body.game)) {
      return NextResponse.json({ error: `Invalid game. Valid: ${VALID_GAMES.join(', ')}` }, { status: 400 });
    }

    // Optional tenant-requested matchmaking override (team size, group
    // count, wait times) — see resolveMatchConfig's own docs for why
    // this is never trusted as-is: every field gets clamped to a
    // platform-safe range regardless of what's requested. undefined if
    // the tenant didn't send matchConfig at all — the vast majority of
    // sessions, and the session token simply omits the field, same as
    // before this existed.
    const matchConfig = body.matchConfig
      ? resolveMatchConfig(body.game as GameType, body.matchConfig)
      : undefined;

    // Same pattern as matchConfig above, for AFK turn-timeout instead of
    // matchmaking shape — only resolved (and only registered as a
    // possibility) for games that have opted into GAME_AFK_CONFIGS; see
    // resolveAfkConfig's own docs. undefined for any game without an
    // entry there, same as matchConfig when the tenant doesn't customize.
    let afkConfig;
    if (body.afkConfig) {
      try {
        afkConfig = resolveAfkConfig(body.game as GameType, body.afkConfig);
      } catch {
        // game has no AFK config registered yet — silently ignored,
        // same as if the tenant hadn't sent it at all, rather than
        // failing the whole session-creation request over an optional
        // field most games don't support yet.
      }
    }

    // 🌐 Generic, opaque game-rules override — unlike matchConfig/
    // afkConfig above, this is NOT resolved/validated here at all.
    // Game rules aren't a shared, cross-game shape (archery's
    // targetDistance/minPower/rings mean nothing to ludo or checkers),
    // so this route just passes whatever the tenant sent straight
    // through, untouched. Each game validates and resolves its OWN
    // contents from this at the moment it actually builds a room — see
    // archery/rules.ts's resolveArcheryRules for the reference pattern.
    // A tenant sending gameRules for a game that doesn't interpret this
    // field yet just has it silently ignored downstream, same
    // "unsupported field is harmless" principle as afkConfig above.
    const gameRules: Record<string, unknown> | undefined =
      body.gameRules && typeof body.gameRules === 'object' ? body.gameRules : undefined;

    // Mode resolution
    let mode: SessionMode = ctx.defaultMode;
    if (body.mode && VALID_MODES.includes(body.mode)) {
      if (ctx.keyType === 'test' && body.mode === 'live') {
        return NextResponse.json({ error: 'Test API key cannot create live sessions' }, { status: 403 });
      }
      mode = body.mode;
    }

    // Match type
    const matchType: MatchType = VALID_MATCHTYPES.includes(body.matchType) ? body.matchType : 'matchmaking';

    if (SINGLE_PLAYER.includes(body.game) && matchType !== 'bot') {
      return NextResponse.json({ error: `${body.game} only supports matchType: bot` }, { status: 400 });
    }

    // Players:
    // - training: we generate anon players server-side, tenant passes count only
    // - live/test: tenant MUST provide player IDs (their own user IDs)
    // - private host: tenant provides 1 player (the host), joiner added via /join
    // - bot: tenant provides 1 player
    if (mode !== 'training') {
      if (!Array.isArray(body.players) || body.players.length === 0) {
        return NextResponse.json({ error: 'players[] required for live and test sessions' }, { status: 400 });
      }
    }

    const playerCount = mode === 'training' ? (body.playerCount ?? 1) : body.players.length;
    const players = mode === 'training'
      ? Array.from({ length: Math.min(playerCount, 2) }, () => ({ id: '', displayName: '' })) // anon — service generates
      : body.players.map((p: any) => ({ id: String(p.id), displayName: String(p.displayName || p.id) }));

    // Integrity check — only runs if tenant has registered a credential for this platform.
    // platform + integrityToken are optional; if tenant has no credential configured, skipped entirely.
    if (body.platform) {
      try {
        const result = await verifyIntegrity(
          ctx.tenant.id,
          body.platform as IntegrityPlatform,
          body.integrityToken,
        );
        // TODO: decide whether to block rooted/jailbroken devices — currently allowed
        // if (result?.isRooted) return NextResponse.json({ error: 'Device integrity check failed' }, { status: 403 });
      } catch (err: any) {
        return NextResponse.json({ error: err.message ?? 'Integrity verification failed' }, { status: 403 });
      }
    }

    const { session, tokens } = await createSession(ctx.tenant, body.game, players, mode, matchType, ctx.keyType, matchConfig, afkConfig, gameRules);

    dispatchWebhook({
      sessionId: session.id,
      game: session.game,
      event: 'session.created',
      extra: {
        matchType: session.matchType,
        roomCode: session.roomCode ?? null,
        createdAt: session.createdAt.toISOString(),
      },
    });

    // `sessionToken` stays as the token for the FIRST player — this keeps
    // the common one-player-at-a-time flow (matchmaking, bot, training)
    // byte-identical to before for existing integrations.
    //
    // `playerTokens` is new: a { playerId: token } map with one distinct
    // token per player. Required whenever more than one player is passed
    // in the same request (e.g. a tenant creating both sides of a test
    // match at once) — each client must get ONLY its own entry from this
    // map, never the same token as another player.
    const firstPlayerId = session.players[0]?.id;
    return NextResponse.json({
      sessionId:       session.id,
      sessionToken:    firstPlayerId ? tokens[firstPlayerId] : undefined,
      playerTokens:    tokens,
      expiresIn:       300,
      game:            session.game,
      mode:            session.mode,
      matchType:       session.matchType,
      roomCode:        session.roomCode,   // only present for private/hosted matches
      players:         session.players,
      theme:           ctx.tenant.theme,
      webhooksEnabled: mode === 'live',
      matchConfig:     matchConfig ?? undefined, // present only if the request customized it — shows the resolved, clamped values actually applied
      afkConfig:       afkConfig ?? undefined,   // same idea, for AFK turn-timeout — only present for games that support it and requests that customized it
      gameRules:       gameRules ?? undefined,   // echoed back RAW (unresolved) — this route never validates it; check each game's own docs for what it actually accepts
    }, { status: 201 });
  });
}