import { NextResponse } from 'next/server';
import type { FeeBreakdown } from '@/lib/fee-breakdown';
import { readFinalizedFees } from '@/lib/finalized-fees';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };
let cached: { data: FeeBreakdown; expires: number } | undefined;
let pending: Promise<FeeBreakdown> | undefined;
let retryAfter = 0;

export async function GET() {
  try {
    if (cached && Date.now() < cached.expires) return NextResponse.json(cached.data, { headers });
    if (Date.now() < retryAfter) {
      return NextResponse.json({ error: 'Finalized fee data is unavailable' }, { status: 503, headers });
    }

    pending ??= readFinalizedFees()
      .then(data => {
        cached = { data, expires: Date.now() + 60_000 };
        return data;
      })
      .catch(error => {
        retryAfter = Date.now() + 15_000;
        throw error;
      })
      .finally(() => { pending = undefined; });
    return NextResponse.json(await pending, { headers });
  } catch (error) {
    console.error('Unable to read finalized fee breakdown:', error);
    return NextResponse.json({ error: 'Finalized fee data is unavailable' }, { status: 503, headers });
  }
}
