import { getSessionById, getTenantById, deliverWebhook } from './service';
import type { GameType } from './types';

interface WebhookEvent {
  sessionId: string;
  game: GameType;
  event: string;
  /** Extra fields merged into the webhook body (overrides auto-injected defaults) */
  extra?: Record<string, unknown>;
}

export async function dispatchWebhook(event: WebhookEvent): Promise<void> {
  try {
    const session = await getSessionById(event.sessionId, event.game);
    if (!session || session.mode !== 'live') return;

    const tenant = await getTenantById(session.tenantId);
    if (!tenant) return;

    await deliverWebhook(tenant, event.game, event.event, {
      sessionId:  session.id,
      game:       session.game,
      mode:       session.mode,
      matchType:  session.matchType,
      players:    session.players,
      ...event.extra,
    });
  } catch (err) {
    console.error(`[Webhooks] ${event.event} failed:`, err);
  }
}


