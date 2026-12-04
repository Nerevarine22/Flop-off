import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BlobPreconditionFailedError, del, get, put } from '@vercel/blob';
import type { FinalizedVouchers } from './finalized-vouchers';
import { buildVoucherIndex, VOUCHER_CATEGORIES, VOUCHER_GENESIS_HASH, type VoucherCategory, type VoucherIndex } from './vouchers';

const SNAPSHOT_NAME = 'flop-testnet-vouchers-v1.json';
const LEASE_NAME = 'flop-testnet-voucher-scan-lease.json';
const LOCAL_PATH = join(process.cwd(), '.data', SNAPSHOT_NAME);
const HASH = /^0x[0-9a-f]{64}$/;
const INTEGER = /^(?:0|[1-9][0-9]{0,38})$/;
const MAX_U128 = (1n << 128n) - 1n;
const LEASE_MS = 6 * 60_000;

type StoredCategory = { assetId: string; total: string; amounts: [string, string][] };
type SavedFile = { content: string; version: string };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value);
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function uint128(value: unknown) {
  if (typeof value !== 'string' || !INTEGER.test(value)) throw new Error('Invalid snapshot balance');
  const amount = BigInt(value);
  if (amount > MAX_U128) throw new Error('Snapshot balance exceeds u128');
  return amount;
}

export function serializeVoucherSnapshot(snapshot: FinalizedVouchers) {
  const categories = {} as Record<VoucherCategory, StoredCategory>;
  for (const { id } of VOUCHER_CATEGORIES) {
    const index = snapshot.categories[id];
    categories[id] = {
      assetId: index.summary.assetId,
      total: index.summary.total,
      amounts: index.wallets.map(wallet => [wallet.id, wallet.amount.toString()]),
    };
  }
  return JSON.stringify({
    schema: 1,
    genesisHash: VOUCHER_GENESIS_HASH,
    block: snapshot.block,
    hash: snapshot.hash,
    scannedAt: snapshot.scannedAt,
    categories,
  });
}

export function deserializeVoucherSnapshot(content: string): FinalizedVouchers {
  const stored = record(JSON.parse(content));
  if (!stored || stored.schema !== 1 || stored.genesisHash !== VOUCHER_GENESIS_HASH ||
    !isSafeInteger(stored.block) || !isHash(stored.hash) || !isSafeInteger(stored.scannedAt) ||
    stored.scannedAt === 0 || stored.scannedAt > Date.now() + 60_000) {
    throw new Error('Invalid FLOP Testnet snapshot header');
  }
  const savedCategories = record(stored.categories);
  const categories = {} as Record<VoucherCategory, VoucherIndex>;
  const instruments = new Set<string>();
  for (const { id } of VOUCHER_CATEGORIES) {
    const category = record(savedCategories?.[id]);
    if (!category || !isHash(category.assetId) || instruments.has(category.assetId) ||
      !Array.isArray(category.amounts)) {
      throw new Error('Invalid snapshot category: ' + id);
    }
    instruments.add(category.assetId);
    const amounts = new Map<string, bigint>();
    for (const pair of category.amounts) {
      if (!Array.isArray(pair) || pair.length !== 2 || !isHash(pair[0]) || amounts.has(pair[0])) {
        throw new Error('Invalid or duplicate snapshot wallet');
      }
      const balance = uint128(pair[1]);
      if (balance === 0n) throw new Error('Unexpected zero snapshot balance');
      amounts.set(pair[0], balance);
    }
    categories[id] = buildVoucherIndex(category.assetId, amounts, uint128(category.total));
  }
  return { block: stored.block, hash: stored.hash, scannedAt: stored.scannedAt, categories };
}

function storageToken() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token && process.env.VERCEL === '1') throw new Error('Connect a private Vercel Blob store for voucher snapshots');
  return token;
}

async function getPrivate(path: string, token: string, version?: string) {
  return get(path, {
    token, access: 'private', useCache: false, ifNoneMatch: version, abortSignal: AbortSignal.timeout(20_000),
  });
}

async function diskVersion() {
  const file = await stat(LOCAL_PATH);
  return file.mtimeMs + ':' + file.size;
}

export async function readVoucherSnapshot(version?: string): Promise<SavedFile | null> {
  const token = storageToken();
  if (token) {
    const result = await getPrivate(SNAPSHOT_NAME, token, version);
    if (!result || result.statusCode === 304) return null;
    return { content: await new Response(result.stream).text(), version: result.blob.etag };
  }
  try {
    const currentVersion = await diskVersion();
    if (currentVersion === version) return null;
    return { content: await readFile(LOCAL_PATH, 'utf8'), version: currentVersion };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function saveVoucherSnapshot(snapshot: FinalizedVouchers) {
  const token = storageToken();
  const content = serializeVoucherSnapshot(snapshot);
  if (token) {
    const file = await put(SNAPSHOT_NAME, content, {
      token, access: 'private', contentType: 'application/json', allowOverwrite: true,
      cacheControlMaxAge: 60, abortSignal: AbortSignal.timeout(30_000),
    });
    return file.etag;
  }

  await mkdir(dirname(LOCAL_PATH), { recursive: true });
  const tempPath = LOCAL_PATH + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    await rename(tempPath, LOCAL_PATH);
  } finally {
    await unlink(tempPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  return diskVersion();
}

async function readLease(token: string) {
  const lease = await getPrivate(LEASE_NAME, token);
  if (!lease || lease.statusCode !== 200) return null;
  const state = record(JSON.parse(await new Response(lease.stream).text()));
  if (!isSafeInteger(state?.expiresAt)) throw new Error('Invalid voucher scan lease');
  return { expiresAt: state.expiresAt, etag: lease.blob.etag };
}

/** Prevent two Vercel instances from scanning the chain concurrently. */
export async function acquireVoucherScanLease(): Promise<(() => Promise<void>) | null> {
  const token = storageToken();
  if (!token) return async () => {};

  const existing = await readLease(token);
  if (existing && existing.expiresAt > Date.now()) return null;

  try {
    const lock = await put(LEASE_NAME, JSON.stringify({ expiresAt: Date.now() + LEASE_MS }), {
      token, access: 'private', contentType: 'application/json', cacheControlMaxAge: 60,
      ifMatch: existing?.etag, allowOverwrite: !!existing, abortSignal: AbortSignal.timeout(15_000),
    });
    return async () => {
      try {
        await del(lock.url, { token, ifMatch: lock.etag, abortSignal: AbortSignal.timeout(10_000) });
      } catch (error) {
        if (!(error instanceof BlobPreconditionFailedError)) console.warn('Voucher scan lease was not removed:', error);
      }
    };
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError) return null;
    // A simultaneous first write can report an existing object instead of an ETag mismatch.
    if (!existing) {
      const competingLease = await readLease(token);
      if (competingLease && competingLease.expiresAt > Date.now()) return null;
    }
    throw error;
  }
}
