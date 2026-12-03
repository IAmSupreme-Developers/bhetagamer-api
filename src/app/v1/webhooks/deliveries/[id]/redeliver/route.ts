import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getWebhookDeliveryForTenant, redeliverWebhook } from '@/lib/gaas/service';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * POST /api/v1/webhooks/deliveries/:id/redeliver — manually re-sends one
 * past delivery's EXACT stored payload (byte-identical, same
 * deliveryId — see redeliverWebhook's own docs for why that matters: a
 * tenant's own idempotency keying on deliveryId must still dedupe this
 * against the original attempt, not be tricked into double-crediting a
 * stake because a "new" delivery id showed up for the same event).
 *
 * Tenant-ownership-checked via getWebhookDeliveryForTenant — a tenant
 * can only ever redeliver its OWN recorded deliveries, same isolation
 * every other /v1 route enforces via ctx.tenant.id from the API key.
 *
 * 📤 Returns: { ok: boolean, status?: number } — the redelivery
 * attempt's own outcome, not the original attempt's.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return withApiKey(req, async (_req, ctx) => {
    const delivery = await getWebhookDeliveryForTenant(ctx.tenant.id, id);
    if (!delivery) {
      return NextResponse.json({ error: 'Delivery not found' }, { status: 404 });
    }
    if (!ctx.tenant.webhookUrl) {
      return NextResponse.json({ error: 'No webhookUrl configured for this tenant' }, { status: 409 });
    }

    const result = await redeliverWebhook(ctx.tenant, delivery.id, delivery.payload);
    return NextResponse.json(result);
  });
}
