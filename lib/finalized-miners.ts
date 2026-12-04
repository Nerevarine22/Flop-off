import { ApiPromise, WsProvider } from '@polkadot/api';
import type { ApiDecoration } from '@polkadot/api/types';
import { summarizeMiners, type MinerActivity, type MinerRegistration, type MinerReservation } from './miners';

const RPC = 'wss://testnet.flop.network';
const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const PAGE_SIZE = 500;
const PAGE_LIMIT = 100;
const PAUSE_MS = 250;

type Storage = ApiDecoration<'promise'>['query'][string][string];

function unsigned(value: unknown): bigint {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^(?:\d+|0x[0-9a-f]+)$/i.test(value)) return BigInt(value);
  throw new Error('Invalid unsigned miner runtime value');
}

function blockNumber(value: unknown) {
  const number = Number(unsigned(value));
  if (!Number.isSafeInteger(number)) throw new Error('Invalid miner runtime block number');
  return number;
}

async function readMap<T>(query: Storage, decode: (value: unknown) => T) {
  const map = new Map<string, T>();
  let startKey: string | undefined;
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const entries = await query.entriesPaged({ args: [], pageSize: PAGE_SIZE, startKey });
    for (const [key, value] of entries) {
      const address = key.args[0]?.toString();
      if (!address || map.has(address)) throw new Error('Unexpected or duplicate miner storage key');
      map.set(address, decode(value.toJSON()));
    }
    await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
    if (entries.length < PAGE_SIZE) return map;
    const endKey = entries[entries.length - 1][0].toHex();
    if (startKey === endKey) throw new Error('Miner storage pagination did not advance');
    startKey = endKey;
  }
  throw new Error('Miner scan exceeded the full snapshot page limit');
}

function decodeRegistration(value: unknown) {
  const miner = value as { isActive?: unknown } | null;
  if (typeof miner?.isActive !== 'boolean') throw new Error('Unsupported miner registration layout');
  return miner.isActive;
}

function decodeCalibration(value: unknown): NonNullable<MinerRegistration['calibration']> {
  const cap = value as { acceptedAt?: unknown; capGflopsPerSec?: unknown } | null;
  return { rate: unsigned(cap?.capGflopsPerSec), acceptedAt: blockNumber(cap?.acceptedAt) };
}

function decodeReservations(value: unknown): MinerReservation[] {
  if (!Array.isArray(value)) throw new Error('Unsupported miner reservations layout');
  const channels = new Set<string>();
  return value.map(raw => {
    const reservation = raw as { channelId?: unknown; rateGnPerSec?: unknown; lapsesAt?: unknown } | null;
    const channel = reservation?.channelId;
    if (!reservation || typeof channel !== 'string' || !/^0x[\da-f]{64}$/i.test(channel) || channels.has(channel)) {
      throw new Error('Invalid channel in miner reservations');
    }
    channels.add(channel);
    return { channel, rate: unsigned(reservation.rateGnPerSec), lapsesAt: blockNumber(reservation.lapsesAt) };
  });
}

export async function readFinalizedMiners(): Promise<MinerActivity> {
  const provider = new WsProvider(RPC, false, {}, 10_000);
  let api: ApiPromise | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await provider.connect();
    api = await Promise.race([
      ApiPromise.create({ provider }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Miner RPC initialization timed out')), 15_000);
      }),
    ]);
    clearTimeout(timer);

    if (api.genesisHash.toHex() !== GENESIS || api.registry.chainSS58 !== 42) {
      throw new Error('Unexpected FLOP Testnet identity');
    }

    const head = await api.rpc.chain.getFinalizedHead();
    const [at, header, runtime] = await Promise.all([
      api.at(head), api.rpc.chain.getHeader(head), api.rpc.state.getRuntimeVersion(head),
    ]);
    if (!runtime.specName.eq('flop-testnet') || !at.runtimeVersion.specVersion.eq(runtime.specVersion)) {
      throw new Error('Finalized miner metadata version mismatch');
    }

    const staking = at.query.minerStaking;
    const calibration = at.query.hwCalibration?.benchmarkBurstCaps;
    const capacityReservations = at.query.computeChannel?.minerCapacityReservations;
    const timestamp = at.query.timestamp?.now;
    const lease = at.consts.hwCalibration?.calibrationLeaseBlocks;
    if (!staking?.miners || !staking.totalMiners || !calibration || !capacityReservations || !timestamp || !lease) {
      throw new Error('Runtime metadata is missing miner capacity information');
    }

    const [totalRegistered, blockTimestamp] = await Promise.all([staking.totalMiners(), timestamp()]);
    const block = header.number.toNumber();
    const leaseBlocks = blockNumber(lease.toString());
    if (leaseBlocks <= 0) throw new Error('Invalid calibration lease');

    // Read each map at the same finalized hash and keep paginated RPC calls paced.
    const registrations = await readMap(staking.miners, decodeRegistration);
    if (registrations.size !== blockNumber(totalRegistered.toString())) throw new Error('Incomplete miner registrations');
    const calibrations = await readMap(calibration, decodeCalibration);
    const reservations = await readMap(capacityReservations, decodeReservations);
    const miners = Array.from(registrations, ([address, active]) => ({
      address,
      active,
      calibration: calibrations.get(address),
      reservations: reservations.get(address),
    }));

    return {
      block,
      hash: head.toHex(),
      blockTime: new Date(blockNumber(blockTimestamp.toString())).toISOString(),
      ...summarizeMiners(miners, block, leaseBlocks),
    };
  } finally {
    clearTimeout(timer);
    if (api) await api.disconnect();
    else await provider.disconnect();
  }
}
