import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { listWebhookDeliveries } from '@/lib/gaas/service';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * GET /api/v1/webhooks/deliveries — lets a tenant query its own past
 * webhook deliveries (built entirely on the existing webhook_deliveries
 * table deliverWebhook already populates — no schema change). Exists
 * specifically for reconciliation: retries give up after a bounded
 * window, so without this, a delivery a tenant's endpoint missed during
 * a brief outage was gone for good — not acceptable once real money
 * (stakes, payouts) depends on these events actually being seen.
 *
 * 📥 Query params (all optional):
 *   - sessionId, event, status ('pending'|'delivered'|'failed') — filters
 *   - before — ISO timestamp cursor from a previous page's last row's
 *     createdAt, for paging further back
 *   - limit — 1-100, default 25
 *
 * 📤 Returns: { deliveries: WebhookDeliveryRow[] } newest first. The
 * `payload` field on each row is the exact JSON string that was (or
 * would be) sent — pass a row's id to POST .../deliveries/:id/redeliver
 * to resend it verbatim.
 */
export async function GET(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const params = req.nextUrl.searchParams;
    const limitParam = params.get('limit');

    const deliveries = await listWebhookDeliveries(ctx.tenant.id, {
      sessionId: params.get('sessionId') ?? undefined,
      event:     params.get('event') ?? undefined,
      status:    params.get('status') ?? undefined,
      before:    params.get('before') ?? undefined,
      limit:     limitParam ? parseInt(limitParam) : undefined,
    });

    return NextResponse.json({ deliveries });
  });
}
