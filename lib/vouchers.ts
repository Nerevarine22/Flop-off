export const VOUCHER_CATEGORIES = [
  { id: 'agent', label: 'Agent', source: 'Agent' },
  { id: 'miner-inference', label: 'Miner Inference', source: 'MinerInferenceFee' },
  { id: 'miner-block-rewards', label: 'Miner Block Rewards', source: 'MinerBlockReward' },
] as const;

export type VoucherCategory = typeof VOUCHER_CATEGORIES[number]['id'];
export const VOUCHER_GENESIS_HASH = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
export const VOUCHER_DECIMALS = 18;
const SCALE = 10n ** BigInt(VOUCHER_DECIMALS);

export interface VoucherWalletRow {
  rank: number;
  address: string;
  balance: string;
  share: number;
  percentile: number;
}

interface VoucherWalletCategoryBalance {
  category: VoucherCategory;
  balance: string;
  rank: number | null;
  percentile: number | null;
}

interface VoucherWalletSearchResult {
  address: string;
  balances: VoucherWalletCategoryBalance[];
}

export interface VoucherSummary {
  assetId: string;
  total: string;
  holders: number;
  holders100: number;
  histogram: { label: string; count: number }[];
  concentration: { label: string; share: number }[];
  top10Share: number;
}

export interface VoucherView {
  category: VoucherCategory;
  block: number;
  hash: string;
  updatedAt: string;
  refreshing: boolean;
  refreshFailed: boolean;
  summary: VoucherSummary;
  wallets: VoucherWalletRow[];
  page: number;
  pages: number;
  search: ({ status: 'found'; wallet: VoucherWalletRow } & VoucherWalletSearchResult)
    | ({ status: 'missing' } & VoucherWalletSearchResult)
    | { status: 'invalid' }
    | null;
}

export function formatVouchers(raw: string, fractionDigits = VOUCHER_DECIMALS) {
  const value = BigInt(raw);
  const whole = (value / SCALE).toLocaleString('en-US');
  const fraction = (value % SCALE).toString().padStart(VOUCHER_DECIMALS, '0');
  const shown = fraction.slice(0, fractionDigits).replace(/0+$/, '');
  if (shown) return whole + '.' + shown;
  return whole === '0' && value > 0n ? '<0.' + '0'.repeat(fractionDigits - 1) + '1' : whole;
}

type RankedWallet = { id: string; amount: bigint; percentile: number };

export interface VoucherIndex {
  summary: VoucherSummary;
  wallets: RankedWallet[];
  ranks: Map<string, number>;
}

function percent(part: bigint, total: bigint) {
  return total === 0n ? 0 : Number(part * 1_000_000n / total) / 10_000;
}

export function voucherShare(amount: bigint, total: string) {
  return percent(amount, BigInt(total));
}

export function buildVoucherIndex(assetId: string, amounts: Map<string, bigint>, supply: bigint): VoucherIndex {
  const wallets: RankedWallet[] = [];
  const histogram = ['<10', '10–19', '20–49', '50–99', '100–999', '1K+']
    .map(label => ({ label, count: 0 }));
  const bounds = [10n, 20n, 50n, 100n, 1_000n].map(bound => bound * SCALE);
  let total = 0n;

  for (const [id, amount] of amounts) {
    if (amount === 0n) continue;
    if (amount < 0n) throw new Error('Negative voucher balance');
    wallets.push({ id, amount, percentile: 0 });
    total += amount;
    const bucket = bounds.findIndex(bound => amount < bound);
    histogram[bucket < 0 ? bounds.length : bucket].count++;
  }
  if (total !== supply) throw new Error('On-chain voucher balances do not match issuance');

  wallets.sort((a, b) => a.amount === b.amount ? (a.id < b.id ? -1 : 1) : a.amount > b.amount ? -1 : 1);
  const ranks = new Map<string, number>();
  const groups = [0n, 0n, 0n, 0n];
  let firstOfTie = 0;
  for (const [index, wallet] of wallets.entries()) {
    if (wallets[index - 1]?.amount !== wallet.amount) firstOfTie = index;
    wallet.percentile = percent(BigInt(wallets.length - firstOfTie), BigInt(wallets.length));
    ranks.set(wallet.id, index);
    groups[index === 0 ? 0 : index < 9 ? 1 : index === 9 ? 2 : 3] += wallet.amount;
  }

  return {
    summary: {
      assetId,
      total: total.toString(),
      holders: wallets.length,
      holders100: histogram[4].count + histogram[5].count,
      histogram,
      concentration: ['Top 1', 'Ranks 2–9', 'Rank 10', 'Remaining'].map((label, index) => ({
        label, share: percent(groups[index], total),
      })),
      top10Share: percent(total - groups[3], total),
    },
    wallets,
    ranks,
  };
}
