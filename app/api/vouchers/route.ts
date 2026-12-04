import { NextRequest, NextResponse } from 'next/server';
import { scanFinalizedVouchers, type FinalizedVouchers } from '@/lib/finalized-vouchers';
import { VOUCHER_CATEGORIES, voucherShare, type VoucherView, type VoucherWalletRow } from '@/lib/vouchers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };
const MAX_AGE_MS = 60 * 60_000;
const RETRY_MS = 60_000;
const PAGE_SIZE = 10;
let cached: FinalizedVouchers | undefined;
let scanning: Promise<void> | undefined;
let failedAt: number | undefined;

function refreshSnapshot() {
  if (scanning || (cached && Date.now() < cached.scannedAt + MAX_AGE_MS) ||
    (failedAt !== undefined && Date.now() < failedAt + RETRY_MS)) return;

  scanning = scanFinalizedVouchers()
    .then(snapshot => { cached = snapshot; failedAt = undefined; })
    .catch(error => {
      failedAt = Date.now();
      console.error('Finalized voucher scan failed:', error);
    })
    .finally(() => { scanning = undefined; });
}

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const category = VOUCHER_CATEGORIES.find(item => item.id === (params.get('category') ?? 'agent'));
  const query = (params.get('wallet') ?? '').trim();
  const requestedPage = Number(params.get('page') ?? 1);
  if (!category || query.length > 80 || !Number.isSafeInteger(requestedPage) || requestedPage < 1) {
    return NextResponse.json({ error: 'Invalid category, wallet or page' }, { status: 400, headers });
  }

  refreshSnapshot();
  const snapshot = cached;
  if (!snapshot) {
    if (scanning) return NextResponse.json({ status: 'indexing' }, { status: 202, headers });
    return NextResponse.json({ error: 'Finalized voucher data is unavailable' }, { status: 503, headers });
  }

  const index = snapshot.categories[category.id];
  const pages = Math.max(1, Math.ceil(index.wallets.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pages);
  const offset = (page - 1) * PAGE_SIZE;
  function walletRow(wallet: typeof index.wallets[number], position: number): VoucherWalletRow {
    return {
      rank: position + 1,
      address: snapshot!.registry.createType('AccountId32', wallet.id).toString(),
      balance: wallet.amount.toString(),
      share: voucherShare(wallet.amount, index.summary.total),
      percentile: wallet.percentile,
    };
  }

  let search: VoucherView['search'] = null;
  if (query) {
    try {
      if (!/^(?:0x[\da-f]{64}|[1-9A-HJ-NP-Za-km-z]{45,50})$/i.test(query)) throw new Error('Invalid wallet');
      const id = snapshot.registry.createType('AccountId32', query).toHex();
      const position = index.ranks.get(id);
      search = position === undefined ? { status: 'missing' }
        : { status: 'found', wallet: walletRow(index.wallets[position], position) };
    } catch {
      search = { status: 'invalid' };
    }
  }

  const response: VoucherView = {
    category: category.id,
    block: snapshot.block,
    hash: snapshot.hash,
    updatedAt: new Date(snapshot.scannedAt).toISOString(),
    refreshing: !!scanning,
    refreshFailed: failedAt !== undefined,
    summary: index.summary,
    wallets: index.wallets.slice(offset, offset + PAGE_SIZE).map((wallet, position) => walletRow(wallet, offset + position)),
    page,
    pages,
    search,
  };
  return NextResponse.json(response, { headers });
}
