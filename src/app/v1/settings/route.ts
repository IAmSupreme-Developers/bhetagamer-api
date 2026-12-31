import { NextRequest } from 'next/server';
import { ownerOnly } from '@/lib/settings/http';

// GET /v1/settings
// Returns every setting this server lets the owner change: its value, default, limits, and who saved it when.
export async function GET(req: NextRequest) {
  return ownerOnly(req, (service) => service.list());
}

// PATCH /v1/settings
// Body: { changes: { "<key>": { value, expectedUpdatedAt } }, changedBy, note? }. expectedUpdatedAt is the updatedAt GET gave
// for the key (null when none). All or nothing: 422 lists each bad key, 409 means someone changed a key since, 503 means
// the store could not be reached. A setting marked with a risk needs a note.
export async function PATCH(req: NextRequest) {
  return ownerOnly(req, async (service, req) => service.save(await req.json().catch(() => null)));
}
