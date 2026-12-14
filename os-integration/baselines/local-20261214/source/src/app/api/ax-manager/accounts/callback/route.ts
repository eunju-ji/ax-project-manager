import type { NextRequest } from 'next/server';
import { completeManagerConsent } from '@/lib/ax-manager/googleCallback';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest) {
  return completeManagerConsent(req, false);
}
