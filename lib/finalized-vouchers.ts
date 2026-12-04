import { ApiPromise, WsProvider } from '@polkadot/api';
import type { Registry } from '@polkadot/types/types';
import { buildVoucherIndex, VOUCHER_CATEGORIES, VOUCHER_DECIMALS, type VoucherCategory, type VoucherIndex } from './vouchers';

const RPC = 'wss://testnet.flop.network';
const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const VOUCHER_ATOMIC_UNIT = '0xa4f71395c7df9b31061c60092c18b4a2385c1163a7a6cb435c9626300c418d72';
const HASH = /^0x[\da-f]{64}$/;
const BATCH = 1000;
const PAGE_LIMIT = 1000;
const MIN_REQUEST_SPACING_MS = 175;

export interface FinalizedVouchers {
  block: number;
  hash: string;
  scannedAt: number;
  registry: Registry;
  categories: Record<VoucherCategory, VoucherIndex>;
}

type Deployment = { environment: string; genesis: string; campaign: string; network: string; policy: string; instruments: string[] };
type Activation = { deployment: Deployment };
type Descriptor = { source: string; atomicUnit: string; genesis: string; campaign: string; network: string; policy: string };
type Asset = { accounts: number; supply: string | number };
type ChangeSet = { block: string; changes: [string, string | null][] };

function atomicValue(value: string) {
  if (!/^0x[\da-f]{32}(?:[\da-f]{2})*$/.test(value)) throw new Error('Malformed voucher balance');
  const bytes = Buffer.from(value.slice(2, 34), 'hex');
  return bytes.readBigUInt64LE(0) + (bytes.readBigUInt64LE(8) << 64n);
}

function rateLimit(provider: WsProvider) {
  let nextRequest = 0;
  return async function request<T>(method: string, params: unknown[]) {
    const scheduled = Math.max(nextRequest, Date.now());
    nextRequest = scheduled + MIN_REQUEST_SPACING_MS;
    const delay = scheduled - Date.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    return provider.send<T>(method, params);
  };
}

async function readBalances(
  request: ReturnType<typeof rateLimit>,
  prefix: string,
  hash: string,
  amounts: Map<string, bigint>,
  addToExisting: boolean,
) {
  let cursor: string | null = null;
  let count = 0;
  const pending: Promise<void>[] = [];

  async function readPage(keys: string[]) {
    const [snapshot] = await request<ChangeSet[]>('state_queryStorageAt', [keys, hash]);
    if (!snapshot || snapshot.block !== hash || snapshot.changes.length !== keys.length) {
      throw new Error('Incomplete balance page at finalized block');
    }

    const expected = new Set(keys);
    for (const [key, data] of snapshot.changes) {
      if (!expected.delete(key) || !data) throw new Error('Unexpected balance key or absent value');
      const account = '0x' + key.slice(-64);
      const balance = atomicValue(data);
      if (!addToExisting && amounts.has(account)) throw new Error('Duplicate voucher account');
      amounts.set(account, (amounts.get(account) ?? 0n) + balance);
    }
  }

  let pageError: unknown;
  for (let page = 0; page < PAGE_LIMIT; page++) {
    try {
      if (pageError) throw pageError;
      const keys: string[] = await request<string[]>('state_getKeysPaged', [prefix, BATCH, cursor, hash]);
      let previous = cursor ?? prefix;
      for (const key of keys) {
        if (!key.startsWith(prefix) || key.length !== prefix.length + 96 || key <= previous) {
          throw new Error('Unexpected storage key or pagination cursor');
        }
        previous = key;
      }
      count += keys.length;
      if (keys.length) {
        pending.push(readPage(keys).catch(error => { pageError ??= error; }));
        cursor = keys[keys.length - 1];
      }
      if (pending.length >= 2) await pending.shift();
      if (keys.length < BATCH) {
        await Promise.all(pending);
        if (pageError) throw pageError;
        return count;
      }
    } catch (error) {
      await Promise.all(pending);
      throw error;
    }
  }
  await Promise.all(pending);
  throw new Error('Voucher scan exceeded the complete-snapshot page limit');
}

export async function scanFinalizedVouchers(): Promise<FinalizedVouchers> {
  const provider = new WsProvider(RPC, false, {}, 12_000);
  let api: ApiPromise | undefined;
  let initTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await provider.connect();
    api = await Promise.race([
      ApiPromise.create({ provider }),
      new Promise<never>((_, reject) => {
        initTimer = setTimeout(() => reject(new Error('Voucher RPC initialization timed out')), 15_000);
      }),
    ]);
    clearTimeout(initTimer);
    if (api.genesisHash.toHex() !== GENESIS || api.registry.chainSS58 !== 42 ||
      api.registry.chainDecimals[0] !== VOUCHER_DECIMALS) throw new Error('Unexpected FLOP Testnet identity');

    const head = await api.rpc.chain.getFinalizedHead();
    const [at, header, version] = await Promise.all([
      api.at(head), api.rpc.chain.getHeader(head), api.rpc.state.getRuntimeVersion(head),
    ]);
    const hash = head.toHex();
    if (!version.specName.eq('flop-testnet') || !at.runtimeVersion.specVersion.eq(version.specVersion)) {
      throw new Error('Finalized voucher metadata version mismatch');
    }

    const balances = at.query.assets?.account;
    const holds = at.query.holder?.balancesOnHold;
    const campaign = at.query.campaign?.campaign;
    const instruments = at.query.ledger?.instruments;
    const assets = at.query.assets?.asset;
    if (!campaign || !instruments || !assets || !balances || !holds) throw new Error('Missing voucher storage');
    for (const [palletName, itemName, value] of [
      ['Assets', 'Account', 'account'],
      ['Holder', 'BalancesOnHold', 'u128'],
    ]) {
      const pallet = at.registry.metadata.pallets.find(item => item.name.eq(palletName));
      const item = pallet?.storage.unwrapOrDefault().items.find(entry => entry.name.eq(itemName));
      if (!item?.type.isMap) throw new Error('Unexpected voucher balance storage');
      const map = item.type.asMap;
      const valueType = at.registry.lookup.getTypeDef(map.value);
      const firstField = Array.isArray(valueType.sub) ? valueType.sub[0] : undefined;
      if (map.hashers.length !== 2 || map.hashers.some(hasher => !hasher.isBlake2128Concat) ||
        at.registry.lookup.getTypeDef(map.key).type !== '(H256,AccountId32)' ||
        (value === 'account' ? firstField?.name !== 'balance' || firstField.type !== 'u128'
          : valueType.type !== value)) {
        throw new Error('Unsupported voucher balance encoding');
      }
    }

    const state = (await campaign()).toJSON() as { active?: Activation; closed?: { activation: Activation } };
    const deployment = (state?.active ?? state?.closed?.activation)?.deployment;
    if (deployment?.environment !== 'Testnet' || deployment.genesis !== GENESIS ||
      deployment.instruments.length !== VOUCHER_CATEGORIES.length ||
      new Set(deployment.instruments).size !== deployment.instruments.length ||
      !deployment.instruments.every(id => HASH.test(id))) throw new Error('Unknown Testnet voucher campaign');

    const definitions = await Promise.all(deployment.instruments.map(async id => {
      const [descriptorValue, assetValue] = await Promise.all([instruments(id), assets(id)]);
      const descriptor = descriptorValue.toJSON() as unknown as Descriptor | null;
      const asset = assetValue.toJSON() as unknown as Asset | null;
      if (!descriptor || !asset || descriptor.atomicUnit !== VOUCHER_ATOMIC_UNIT || descriptor.genesis !== GENESIS ||
        descriptor.campaign !== deployment.campaign || descriptor.network !== deployment.network ||
        descriptor.policy !== deployment.policy || !Number.isSafeInteger(asset.accounts) || asset.accounts < 0) {
        throw new Error('Unverified Testnet voucher instrument');
      }
      return { id, source: descriptor.source, accountCount: asset.accounts, supply: BigInt(asset.supply) };
    }));

    const request = rateLimit(provider);
    const categories = {} as Record<VoucherCategory, VoucherIndex>;
    for (const category of VOUCHER_CATEGORIES) {
      const definition = definitions.find(instrument => instrument.source === category.source);
      if (!definition) throw new Error('Missing voucher category: ' + category.label);
      const amounts = new Map<string, bigint>();
      const count = await readBalances(request, balances.keyPrefix(definition.id), hash, amounts, false);
      if (count !== definition.accountCount) throw new Error('Incomplete voucher account scan');
      await readBalances(request, holds.keyPrefix(definition.id), hash, amounts, true);
      categories[category.id] = buildVoucherIndex(definition.id, amounts, definition.supply);
    }

    return { block: header.number.toNumber(), hash, scannedAt: Date.now(), registry: at.registry, categories };
  } finally {
    clearTimeout(initTimer);
    if (api) await api.disconnect();
    else await provider.disconnect();
  }
}
