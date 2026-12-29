import { config } from '@/lib/config';
import { supabase } from './db';
import type {
  TenantBot, BotMatchmakingConfig, GameRecord,
  BotTrainingJob, BotGameType, TrainingTrigger,
} from './types';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toBot(r: Record<string, unknown>): TenantBot {
  return {
    id:                r.id as string,
    tenantId:          r.tenant_id as string,
    game:              r.game as BotGameType,
    name:              r.name as string,
    playerId:          r.player_id as string,
    displayName:       r.display_name as string,
    botType:           r.bot_type as TenantBot['botType'],
    matchmakingWeight: r.matchmaking_weight as number,
    difficulty:        r.difficulty as TenantBot['difficulty'],
    targetRating:      r.target_rating as TenantBot['targetRating'],
    currentRating:     r.current_rating as number | undefined,
    displayRating:     r.display_rating as number | undefined,
    modelData:         r.model_data as TenantBot['modelData'],
    retrainThreshold:  r.retrain_threshold as number,
    gamesSinceRetrain: r.games_since_retrain as number,
    lastTrainedAt:     r.last_trained_at ? new Date(r.last_trained_at as string) : null,
    isActive:          r.is_active as boolean,
    createdAt:         new Date(r.created_at as string),
  };
}

function toRecord(r: Record<string, unknown>): GameRecord {
  return {
    id:              r.id as string,
    tenantId:        r.tenant_id as string,
    game:            r.game as BotGameType,
    sessionId:       r.session_id as string,
    players:         r.players as GameRecord['players'],
    moves:           r.moves as unknown[],
    result:          r.result as GameRecord['result'],
    playerGrades:    r.player_grades as Record<string, number> | undefined,
    analysis:        r.analysis ?? undefined,
    usedForTraining: r.used_for_training as boolean,
    createdAt:       new Date(r.created_at as string),
  };
}

// ─── Bot CRUD ─────────────────────────────────────────────────────────────────

export async function createBot(
  tenantId: string,
  data: Omit<TenantBot, 'id' | 'tenantId' | 'currentRating' | 'modelData' | 'gamesSinceRetrain' | 'lastTrainedAt' | 'isActive' | 'createdAt'>
): Promise<TenantBot> {
  const { data: row, error } = await supabase
    .from('tenant_bots')
    .insert({
      tenant_id:          tenantId,
      game:               data.game,
      name:               data.name,
      player_id:          data.playerId,
      display_name:       data.displayName,
      bot_type:           data.botType,
      matchmaking_weight: data.matchmakingWeight,
      difficulty:         data.difficulty ?? null,
      target_rating:      data.targetRating ?? null,
      display_rating:     data.displayRating ?? null,
      retrain_threshold:  data.retrainThreshold,
    })
    .select()
    .single();
  if (error) throw error;
  return toBot(row);
}

export async function getBots(tenantId: string, game: BotGameType, includeInactive = false): Promise<TenantBot[]> {
  let query = supabase.from('tenant_bots').select().eq('tenant_id', tenantId).eq('game', game);
  if (!includeInactive) query = query.eq('is_active', true);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(toBot);
}

export async function getBot(tenantId: string, botId: string): Promise<TenantBot | null> {
  const { data, error } = await supabase
    .from('tenant_bots')
    .select()
    .eq('tenant_id', tenantId)
    .eq('id', botId)
    .single();
  if (error) return null;
  return toBot(data);
}

export async function updateBot(
  tenantId: string,
  botId: string,
  patch: Partial<Pick<TenantBot, 'name' | 'matchmakingWeight' | 'difficulty' | 'targetRating' | 'displayRating' | 'retrainThreshold' | 'isActive'>>
): Promise<void> {
  const update: Record<string, unknown> = {};
  if (patch.name               !== undefined) update.name                = patch.name;
  if (patch.matchmakingWeight  !== undefined) update.matchmaking_weight  = patch.matchmakingWeight;
  if (patch.difficulty         !== undefined) update.difficulty          = patch.difficulty;
  if (patch.targetRating       !== undefined) update.target_rating       = patch.targetRating;
  if (patch.displayRating      !== undefined) update.display_rating      = patch.displayRating;
  if (patch.retrainThreshold   !== undefined) update.retrain_threshold   = patch.retrainThreshold;
  if (patch.isActive           !== undefined) update.is_active           = patch.isActive;

  const { error } = await supabase
    .from('tenant_bots')
    .update(update)
    .eq('tenant_id', tenantId)
    .eq('id', botId);
  if (error) throw error;
}

export async function deleteBot(tenantId: string, botId: string): Promise<void> {
  const { error } = await supabase
    .from('tenant_bots')
    .update({ is_active: false })
    .eq('tenant_id', tenantId)
    .eq('id', botId);
  if (error) throw error;
}

// ─── Matchmaking config ───────────────────────────────────────────────────────

export async function getMatchmakingConfig(
  tenantId: string,
  game: BotGameType
): Promise<BotMatchmakingConfig> {
  if (!config.DB_BOTS) return { tenantId, game, fallbackDelaySec: 15, enabled: true };
  const { data } = await supabase
    .from('bot_matchmaking_config')
    .select()
    .eq('tenant_id', tenantId)
    .eq('game', game)
    .single();

  // Return defaults if not configured
  return data
    ? { tenantId, game, fallbackDelaySec: data.fallback_delay_sec, enabled: data.enabled }
    : { tenantId, game, fallbackDelaySec: 15, enabled: true };
}

export async function upsertMatchmakingConfig(
  tenantId: string,
  game: BotGameType,
  patch: Partial<Pick<BotMatchmakingConfig, 'fallbackDelaySec' | 'enabled'>>
): Promise<void> {
  const { error } = await supabase
    .from('bot_matchmaking_config')
    .upsert({
      tenant_id:          tenantId,
      game,
      fallback_delay_sec: patch.fallbackDelaySec ?? 15,
      enabled:            patch.enabled ?? true,
    });
  if (error) throw error;
}

// ─── Game records ─────────────────────────────────────────────────────────────

export async function saveGameRecord(
  tenantId: string,
  game: BotGameType,
  record: Omit<GameRecord, 'id' | 'tenantId' | 'game' | 'usedForTraining' | 'createdAt'>
): Promise<GameRecord> {
  const { data, error } = await supabase
    .from('game_records')
    .insert({
      tenant_id:  tenantId,
      game,
      session_id: record.sessionId,
      players:    record.players,
      moves:      record.moves,
      result:     record.result,
    })
    .select()
    .single();
  if (error) throw error;
  return toRecord(data);
}

export async function savePlayerGrades(
  recordId: string,
  grades: Record<string, number>
): Promise<void> {
  const { error } = await supabase
    .from('game_records')
    .update({ player_grades: grades })
    .eq('id', recordId);
  if (error) throw error;
}

export async function saveGameAnalysis(recordId: string, analysis: unknown): Promise<void> {
  const { error } = await supabase
    .from('game_records')
    .update({ analysis })
    .eq('id', recordId);
  if (error) throw error;
}

/** The newest record of a session, for the tenant that owns it. */
export async function getGameRecordBySession(tenantId: string, game: BotGameType, sessionId: string): Promise<GameRecord | null> {
  const { data, error } = await supabase
    .from('game_records')
    .select()
    .eq('tenant_id', tenantId)
    .eq('game', game)
    .eq('session_id', sessionId)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return data && data.length ? toRecord(data[0]) : null;
}

/** Fetch untraining records for a tenant+game, up to limit */
export async function getUntrainedRecords(
  tenantId: string,
  game: BotGameType,
  limit = 500
): Promise<GameRecord[]> {
  const { data, error } = await supabase
    .from('game_records')
    .select()
    .eq('tenant_id', tenantId)
    .eq('game', game)
    .eq('used_for_training', false)
    .not('player_grades', 'is', null)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map(toRecord);
}

export async function markRecordsUsed(recordIds: string[]): Promise<void> {
  const { error } = await supabase
    .from('game_records')
    .update({ used_for_training: true })
    .in('id', recordIds);
  if (error) throw error;
}

// ─── Training jobs ────────────────────────────────────────────────────────────

export async function createTrainingJob(
  tenantId: string,
  botId: string,
  game: BotGameType,
  trigger: TrainingTrigger
): Promise<BotTrainingJob> {
  const { data, error } = await supabase
    .from('bot_training_jobs')
    .insert({ tenant_id: tenantId, bot_id: botId, game, trigger })
    .select()
    .single();
  if (error) throw error;
  return {
    id: data.id, tenantId, botId, game, trigger,
    status: 'pending', createdAt: new Date(data.created_at),
  };
}

export async function updateTrainingJob(
  jobId: string,
  patch: Partial<Pick<BotTrainingJob, 'status' | 'recordsUsed' | 'error' | 'startedAt' | 'finishedAt'>>
): Promise<void> {
  const update: Record<string, unknown> = {};
  if (patch.status      !== undefined) update.status       = patch.status;
  if (patch.recordsUsed !== undefined) update.records_used = patch.recordsUsed;
  if (patch.error       !== undefined) update.error        = patch.error;
  if (patch.startedAt   !== undefined) update.started_at   = patch.startedAt;
  if (patch.finishedAt  !== undefined) update.finished_at  = patch.finishedAt;
  const { error } = await supabase.from('bot_training_jobs').update(update).eq('id', jobId);
  if (error) throw error;
}

// ─── Weighted bot selection for matchmaking ───────────────────────────────────

/** Pick a random active bot for a tenant+game weighted by matchmaking_weight */
export async function pickMatchmakingBot(
  tenantId: string,
  game: BotGameType
): Promise<TenantBot | null> {
  if (!config.DB_BOTS) return null;
  const bots = await getBots(tenantId, game);
  if (!bots.length) return null;

  const total = bots.reduce((s, b) => s + b.matchmakingWeight, 0);
  if (total === 0) return bots[Math.floor(Math.random() * bots.length)];

  let rand = Math.random() * total;
  for (const bot of bots) {
    rand -= bot.matchmakingWeight;
    if (rand <= 0) return bot;
  }
  return bots[bots.length - 1];
}
