import { NextResponse } from 'next/server';
import { readFinalizedMiners } from '@/lib/finalized-miners';
import type { MinerActivity } from '@/lib/miners';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };
const REFRESH_MS = 120_000;
let cached: { data: MinerActivity; expires: number } | undefined;
let pending: Promise<MinerActivity> | undefined;
let retryAfter = 0;

function respond(data: MinerActivity, stale = false) {
  return NextResponse.json({ data, stale }, { headers });
}

export async function GET() {
  if (cached && Date.now() < cached.expires) return respond(cached.data);

  try {
    if (Date.now() >= retryAfter) {
      pending ??= readFinalizedMiners()
        .then(data => {
          cached = { data, expires: Date.now() + REFRESH_MS };
          return data;
        })
        .catch(error => {
          retryAfter = Date.now() + 30_000;
          console.error('Failed to read finalized miner activity:', error);
          throw error;
        })
        .finally(() => { pending = undefined; });

      return respond(await pending);
    }
  } catch {
    // Keep the previous complete snapshot available when the RPC cannot refresh it.
  }

  if (cached) return respond(cached.data, true);
  return NextResponse.json({ error: 'Finalized miner activity unavailable' }, { status: 503, headers });
}
