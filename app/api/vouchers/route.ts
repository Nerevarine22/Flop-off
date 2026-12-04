import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { scanFinalizedVouchers, type FinalizedVouchers } from '@/lib/finalized-vouchers';
import {
  acquireVoucherScanLease, deserializeVoucherSnapshot, readVoucherSnapshot, saveVoucherSnapshot,
} from '@/lib/voucher-snapshot-store';
import { VOUCHER_CATEGORIES, voucherShare, type VoucherIndex, type VoucherView, type VoucherWalletRow } from '@/lib/vouchers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const headers = { 'Cache-Control': 'no-store' };
const MAX_AGE_MS = 60 * 60_000;
const RETRY_MS = 60_000;
const STORE_POLL_MS = 8_000;
const PAGE_SIZE = 10;
let cached: FinalizedVouchers | undefined;
let version: string | undefined;
let hydrating: Promise<void> | undefined;
let nextStorageCheck = 0;
let scanning = false;
let otherInstanceScanning = false;
let nextScan = 0;
let refreshFailed = false;

function isFresh() {
  return cached !== undefined && Date.now() < cached.scannedAt + MAX_AGE_MS;
}

async function restoreSnapshot() {
  const saved = await readVoucherSnapshot(version);
  if (!saved) return;
  version = saved.version;
  let snapshot: FinalizedVouchers;
  try {
    snapshot = deserializeVoucherSnapshot(saved.content);
  } catch (error) {
    console.warn('Ignoring invalid saved voucher snapshot:', error);
    return;
  }
  if (!cached || (snapshot.block >= cached.block && snapshot.scannedAt >= cached.scannedAt)) {
    cached = snapshot;
    refreshFailed = false;
    otherInstanceScanning = false;
  }
}

async function loadInitialSnapshot() {
  if (cached) return;
  if (hydrating) return hydrating;
  if (Date.now() < nextStorageCheck) return;
  nextStorageCheck = Date.now() + STORE_POLL_MS;
  hydrating = restoreSnapshot().catch(error => {
    refreshFailed = true;
    otherInstanceScanning = false;
    nextScan = Date.now() + RETRY_MS;
    console.error('Saved voucher snapshot unavailable:', error);
  }).finally(() => { hydrating = undefined; });
  return hydrating;
}

function refreshSnapshot() {
  if (scanning || isFresh() || Date.now() < nextScan) return;
  scanning = true;

  after(async () => {
    let release: (() => Promise<void>) | null = null;
    try {
      release = await acquireVoucherScanLease();
      if (!release) {
        otherInstanceScanning = true;
        nextScan = Date.now() + STORE_POLL_MS;
        return;
      }
      otherInstanceScanning = false;

      // A different instance might have saved a complete snapshot before this lease was acquired.
      await restoreSnapshot();
      if (isFresh()) return;

      const snapshot = await scanFinalizedVouchers();
      if (cached && snapshot.block < cached.block) throw new Error('Voucher finalized block moved backwards');
      version = await saveVoucherSnapshot(snapshot);
      cached = snapshot;
      refreshFailed = false;
    } catch (error) {
      otherInstanceScanning = false;
      refreshFailed = true;
      nextScan = Date.now() + RETRY_MS;
      console.error('Finalized voucher refresh failed:', error);
    } finally {
      try {
        await release?.();
      } finally {
        scanning = false;
      }
    }
  });
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const category = VOUCHER_CATEGORIES.find(item => item.id === (params.get('category') ?? 'agent'));
  const query = (params.get('wallet') ?? '').trim();
  const requestedPage = Number(params.get('page') ?? 1);
  if (!category || query.length > 80 || !Number.isSafeInteger(requestedPage) || requestedPage < 1) {
    return NextResponse.json({ error: 'Invalid category, wallet or page' }, { status: 400, headers });
  }

  await loadInitialSnapshot();
  refreshSnapshot();
  const snapshot = cached;
  const refreshing = scanning || otherInstanceScanning;
  if (!snapshot) {
    if (refreshing) return NextResponse.json({ status: 'indexing' }, { status: 202, headers });
    return NextResponse.json({ error: 'Finalized voucher data is unavailable' }, { status: 503, headers });
  }

  const index = snapshot.categories[category.id];
  const pages = Math.max(1, Math.ceil(index.wallets.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pages);
  const offset = (page - 1) * PAGE_SIZE;
  function walletRow(ranking: VoucherIndex, position: number): VoucherWalletRow {
    const wallet = ranking.wallets[position];
    return {
      rank: position + 1,
      address: encodeAddress(wallet.id, 42),
      balance: wallet.amount.toString(),
      share: voucherShare(wallet.amount, ranking.summary.total),
      percentile: wallet.percentile,
    };
  }

  let search: VoucherView['search'] = null;
  if (query) {
    let bytes: Uint8Array | undefined;
    try {
      bytes = decodeAddress(query);
    } catch {
      // A malformed address does not have a balance or rank.
    }
    if (bytes?.length !== 32) {
      search = { status: 'invalid' };
    } else {
      const account = '0x' + Buffer.from(bytes).toString('hex');
      const address = encodeAddress(bytes, 42);
      const matches = VOUCHER_CATEGORIES.map(({ id }) => {
        const ranking = snapshot.categories[id];
        const position = ranking.ranks.get(account);
        return { category: id, wallet: position === undefined ? null : walletRow(ranking, position) };
      });
      const balances = matches.map(({ category: id, wallet }) => ({
        category: id,
        balance: wallet?.balance ?? '0',
        rank: wallet?.rank ?? null,
        percentile: wallet?.percentile ?? null,
      }));
      const preferred = matches.find(match => match.category === category.id)?.wallet
        ?? matches.find(match => match.wallet)?.wallet;
      search = preferred ? { status: 'found', address, balances, wallet: preferred }
        : { status: 'missing', address, balances };
    }
  }

  const response: VoucherView = {
    category: category.id,
    block: snapshot.block,
    hash: snapshot.hash,
    updatedAt: new Date(snapshot.scannedAt).toISOString(),
    refreshing,
    refreshFailed,
    summary: index.summary,
    wallets: index.wallets.slice(offset, offset + PAGE_SIZE).map((_, position) => walletRow(index, offset + position)),
    page,
    pages,
    search,
  };
  return NextResponse.json(response, { headers });
}
