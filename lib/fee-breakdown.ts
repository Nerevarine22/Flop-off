export const FEE_CATEGORIES = [
  { id: 'open', label: 'Open channel' },
  { id: 'settlement', label: 'Settlement' },
  { id: 'refund', label: 'Refund' },
  { id: 'transfer', label: 'Transfer' },
] as const;

export type FeeCategory = typeof FEE_CATEGORIES[number]['id'];

export interface FeeObservation {
  category: FeeCategory;
  failed: boolean;
  inclusionFee: bigint | null;
}

export interface FeeBreakdownRow {
  category: FeeCategory;
  transactions: number;
  failed: number;
  feeSamples: number;
  failedInclusionFeeFlop: string | null;
  medianFlop: string | null;
  p95Flop: string | null;
}

export interface FeeBreakdown {
  firstBlock: number;
  lastBlock: number;
  blockCount: number;
  rows: FeeBreakdownRow[];
}

const categoriesByCall = new Map<string, FeeCategory>([
  ['computeChannel.openChannel', 'open'],
  ['computeChannel.openChannelWithOffer', 'open'],
  ['computeChannel.openChannelWithProfiledOffer', 'open'],
  ['computeChannel.forceOpen', 'open'],
  ['computeChannel.settle', 'settlement'],
  ['computeChannel.certificateSettle', 'settlement'],
  ['computeChannel.forceSettle', 'settlement'],
  ['computeChannel.finalize', 'settlement'],
  ['computeChannel.timeout', 'refund'],
  ['computeChannel.expireForceOpen', 'refund'],
  ['balances.transferAllowDeath', 'transfer'],
  ['balances.transferKeepAlive', 'transfer'],
  ['balances.transferAll', 'transfer'],
]);

export function classifyCall(section: string, method: string) {
  return categoriesByCall.get(section + '.' + method);
}

function formatDecimal(value: bigint, decimals = 18) {
  const digits = value.toString().padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return digits.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}

export function summarizeFees(observations: FeeObservation[]): FeeBreakdownRow[] {
  return FEE_CATEGORIES.map(({ id }) => {
    const matching = observations.filter(observation => observation.category === id);
    const successfulFees: bigint[] = [];
    let failed = 0;
    let failedTotal = 0n;
    let hasFailedFees = false;

    for (const { failed: didFail, inclusionFee } of matching) {
      if (didFail) {
        failed++;
        if (inclusionFee !== null) {
          failedTotal += inclusionFee;
          hasFailedFees = true;
        }
      } else if (inclusionFee !== null) {
        successfulFees.push(inclusionFee);
      }
    }

    successfulFees.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    const count = successfulFees.length;
    const midpoint = Math.floor(count / 2);
    let medianFlop: string | null = null;
    if (count > 0) {
      // A median can include half a planck. Use one extra decimal digit to preserve it.
      medianFlop = count % 2 === 1
        ? formatDecimal(successfulFees[midpoint])
        : formatDecimal((successfulFees[midpoint - 1] + successfulFees[midpoint]) * 5n, 19);
    }

    return {
      category: id,
      transactions: matching.length,
      failed,
      feeSamples: count,
      failedInclusionFeeFlop: hasFailedFees ? formatDecimal(failedTotal) : null,
      medianFlop,
      p95Flop: count ? formatDecimal(successfulFees[Math.ceil(count * 0.95) - 1]) : null,
    };
  });
}
