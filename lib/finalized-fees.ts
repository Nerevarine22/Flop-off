import { ApiPromise, WsProvider } from '@polkadot/api';
import type { Registry } from '@polkadot/types/types';
import type { EventRecord } from '@polkadot/types/interfaces';
import { classifyCall, summarizeFees, type FeeBreakdown, type FeeObservation } from './fee-breakdown';

const RPC = 'wss://testnet.flop.network';
const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const WINDOW = 40;
const CONCURRENT_BLOCKS = 3;
const BATCH_INTERVAL_MS = 800;

type BlockPayload = { block: { header: { number: string; parentHash: string }; extrinsics: string[] } };
type ObservedBlock = { hash: string; parentHash: string; observations: FeeObservation[] };
const blockCache = new Map<string, ObservedBlock>();

async function readBlock(
  provider: WsProvider,
  registry: Registry,
  eventsKey: string,
  hash: string,
  height: number,
): Promise<ObservedBlock> {
  const cached = blockCache.get(hash);
  if (cached) return cached;

  const [payload, eventsHex] = await Promise.all([
    provider.send<BlockPayload>('chain_getBlock', [hash]),
    provider.send<string>('state_getStorage', [eventsKey, hash]),
  ]);
  if (!payload?.block || BigInt(payload.block.header.number) !== BigInt(height) || !eventsHex) {
    throw new Error('Incomplete finalized block data');
  }

  const events = registry.createType('Vec<EventRecord>', eventsHex) as Iterable<EventRecord>;
  const results = new Map<number, boolean>();
  const fees = new Map<number, bigint>();

  for (const { event, phase } of events) {
    if (!phase.isApplyExtrinsic) continue;
    const index = phase.asApplyExtrinsic.toNumber();
    if (event.section === 'system' && event.method === 'ExtrinsicSuccess') results.set(index, false);
    if (event.section === 'system' && event.method === 'ExtrinsicFailed') results.set(index, true);
    if (event.section === 'transactionPayment' && event.method === 'TransactionFeePaid') {
      const actual = BigInt(event.data[1].toString());
      const tip = BigInt(event.data[2].toString());
      if (tip > actual) throw new Error('Unexpected amount in TransactionFeePaid');
      fees.set(index, (fees.get(index) ?? 0n) + actual - tip);
    }
  }

  const observations: FeeObservation[] = [];
  for (const [index, hex] of payload.block.extrinsics.entries()) {
    const extrinsic = registry.createType('Extrinsic', hex);
    const category = classifyCall(extrinsic.method.section, extrinsic.method.method);
    if (!extrinsic.isSigned || !category) continue;

    const failed = results.get(index);
    if (failed === undefined) throw new Error('Missing extrinsic result in finalized block');
    observations.push({ category, failed, inclusionFee: fees.get(index) ?? null });
  }

  const block = { hash, parentHash: payload.block.header.parentHash, observations };
  blockCache.set(hash, block);
  if (blockCache.size > WINDOW * 3) {
    const oldest = blockCache.keys().next().value;
    if (oldest) blockCache.delete(oldest);
  }
  return block;
}

export async function readFinalizedFees(): Promise<FeeBreakdown> {
  const provider = new WsProvider(RPC, false, {}, 8000);
  let api: ApiPromise | undefined;
  let initTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    await provider.connect();
    api = await Promise.race([
      ApiPromise.create({ provider }),
      new Promise<never>((_, reject) => {
        initTimer = setTimeout(() => reject(new Error('RPC initialization timed out')), 12000);
      }),
    ]);
    clearTimeout(initTimer);
    if (api.genesisHash.toHex() !== GENESIS || api.registry.chainDecimals[0] !== 18) {
      throw new Error('Unexpected FLOP Testnet network');
    }

    const headHash = await api.rpc.chain.getFinalizedHead();
    const [head, at] = await Promise.all([api.rpc.chain.getHeader(headHash), api.at(headHash)]);
    if (!at.runtimeVersion.specName.eq('flop-testnet')) throw new Error('Unexpected runtime identity');

    const events = at.query.system?.events;
    const feePaid = at.events.transactionPayment?.TransactionFeePaid;
    if (!events || !feePaid) throw new Error('Runtime metadata is missing fee events');
    const fields = feePaid.meta.fields;
    if (fields[1]?.name.toString() !== 'actual_fee' || fields[2]?.name.toString() !== 'tip') {
      throw new Error('Unsupported TransactionFeePaid metadata');
    }
    const eventsKey = events.key();
    const lastBlock = head.number.toNumber();
    const firstBlock = Math.max(1, lastBlock - WINDOW + 1);
    const blockCount = lastBlock - firstBlock + 1;
    const heights = Array.from({ length: blockCount }, (_, index) => firstBlock + index);

    // The parent runtime executes each block. Avoid mixing incompatible metadata across upgrades.
    const firstParentHash = await api.rpc.chain.getBlockHash(firstBlock - 1);
    const parentVersions = await Promise.all(
      [firstParentHash, head.parentHash].map(hash => api!.rpc.state.getRuntimeVersion(hash)),
    );
    if (parentVersions.some(version =>
      !version.specName.eq('flop-testnet') || !version.specVersion.eq(at.runtimeVersion.specVersion),
    )) {
      throw new Error('Finalized sample spans a runtime upgrade');
    }

    const blocks: ObservedBlock[] = [];
    for (let i = 0; i < heights.length; i += CONCURRENT_BLOCKS) {
      const batchStarted = Date.now();
      const batch = heights.slice(i, i + CONCURRENT_BLOCKS);
      blocks.push(...await Promise.all(batch.map(async height => {
        const hash = height === lastBlock ? headHash.toHex()
          : await provider.send<string>('chain_getBlockHash', [height]);
        if (!hash) throw new Error('Finalized block hash unavailable');
        return readBlock(provider, at.registry, eventsKey, hash, height);
      })));
      if (i + CONCURRENT_BLOCKS < heights.length) {
        const remaining = BATCH_INTERVAL_MS - (Date.now() - batchStarted);
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      }
    }

    let parentHash: string = firstParentHash.toHex();
    for (const block of blocks) {
      if (block.parentHash !== parentHash) throw new Error('Finalized sample is not contiguous');
      parentHash = block.hash;
    }

    return {
      firstBlock,
      lastBlock,
      blockCount,
      rows: summarizeFees(blocks.flatMap(block => block.observations)),
    };
  } finally {
    clearTimeout(initTimer);
    if (api) await api.disconnect();
    else await provider.disconnect();
  }
}
