import { ApiPromise, WsProvider } from '@polkadot/api';
import { NextResponse } from 'next/server';
import { quoteChannelOpeningFee } from '@/lib/channel-fee';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const SCALE = 10n ** 18n;
const REGISTRATION_THRESHOLD = 3n * SCALE / 10n;
const headers = { 'Cache-Control': 'no-store' };

type Result = {
  multiplier: string;
  channelOpeningFee: { flop: string; exceedsRegistrationThreshold: boolean } | null;
  finalizedBlock: string;
  blockHash: string;
  updatedAt: string;
  specVersion: string;
};

let cached: { data: Result; expires: number } | undefined;
let pending: Promise<Result> | undefined;

function formatFixed(raw: bigint) {
  const whole = raw / SCALE;
  const fraction = (raw % SCALE).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? whole.toString() + '.' + fraction : whole.toString();
}

async function withTimeout<T>(work: Promise<T>, milliseconds: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('RPC request timed out')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readSnapshot(): Promise<Result> {
  const provider = new WsProvider('wss://testnet.flop.network', false);
  let api: ApiPromise | undefined;

  try {
    await withTimeout(provider.connect(), 12000);
    api = await withTimeout(ApiPromise.create({ provider }), 15000);
    if (api.genesisHash.toHex() !== GENESIS || api.registry.chainDecimals[0] !== 18) {
      throw new Error('Unexpected FLOP Testnet identity or token decimals');
    }

    const hash = await api.rpc.chain.getFinalizedHead();
    const blockHash = hash.toHex();
    const [at, runtimeVersion] = await Promise.all([api.at(hash), api.rpc.state.getRuntimeVersion(hash)]);
    if (!runtimeVersion.specName.eq('flop-testnet') || !at.runtimeVersion.specVersion.eq(runtimeVersion.specVersion)) {
      throw new Error('Finalized runtime identity or metadata version mismatch');
    }

    const query = at.query.transactionPayment?.nextFeeMultiplier;
    const pallet = at.registry.metadata.pallets.find(({ name }) => name.eq('TransactionPayment'));
    const storage = pallet?.storage.unwrapOrDefault().items.find(({ name }) => name.eq('NextFeeMultiplier'));
    if (!query || !storage?.type.isPlain) throw new Error('Multiplier storage unavailable');
    const type = at.registry.lookup.getTypeDef(storage.type.asPlain);
    if (type.lookupNameRoot !== 'SpArithmeticFixedPointFixedU128' || type.type !== 'u128') {
      throw new Error('Unexpected multiplier type');
    }

    const [value, header, openingFee] = await Promise.all([
      query(),
      api.rpc.chain.getHeader(hash),
      quoteChannelOpeningFee(provider, at, blockHash, GENESIS, runtimeVersion).catch((error: unknown) => {
        console.warn('Channel opening fee unavailable:', error);
        return null;
      }),
    ]);

    return {
      multiplier: formatFixed(BigInt(value.toString())),
      channelOpeningFee: openingFee === null ? null : {
        flop: formatFixed(openingFee),
        exceedsRegistrationThreshold: openingFee > REGISTRATION_THRESHOLD,
      },
      finalizedBlock: header.number.toString(),
      blockHash,
      updatedAt: new Date().toISOString(),
      specVersion: at.runtimeVersion.specVersion.toString(),
    };
  } finally {
    if (api) await api.disconnect();
    else await provider.disconnect();
  }
}

export async function GET() {
  try {
    if (cached && Date.now() < cached.expires) return NextResponse.json(cached.data, { headers });
    pending ??= readSnapshot()
      .then(data => {
        cached = { data, expires: Date.now() + 60000 };
        return data;
      })
      .finally(() => { pending = undefined; });

    return NextResponse.json(await pending, { headers });
  } catch (error) {
    console.error('Finalized network data unavailable:', error);
    return NextResponse.json({ error: 'Finalized network data is unavailable' }, { status: 503, headers });
  }
}
