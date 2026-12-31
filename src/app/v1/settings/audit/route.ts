import { NextRequest } from 'next/server';
import { ownerOnly } from '@/lib/settings/http';

// GET /v1/settings/audit?limit=50&before=<entry id>
// Every saved change, newest first: key, old and new value, who, when, and the note.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  return ownerOnly(req, (service) => service.audit({ limit: q.get('limit') ?? undefined, before: q.get('before') ?? undefined }));
}
