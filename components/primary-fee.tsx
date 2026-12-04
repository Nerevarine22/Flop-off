import { AlertTriangle, ChevronDown, Info, Layers3 } from 'lucide-react';
import type { ChannelOpeningFee } from '@/lib/data';

type Props = {
  fee: ChannelOpeningFee | null;
  multiplier: string | undefined;
  loading: boolean;
};

function compactDecimal(value: string, digits: number) {
  const [whole, fraction = ''] = value.split('.');
  const shortFraction = fraction.slice(0, digits).replace(/0+$/, '');
  return shortFraction ? whole + '.' + shortFraction : whole;
}

function exceedsStarterBudget(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) > 0n || BigInt(fraction.padEnd(18, '0')) > 500_000_000_000_000_000n;
}

export function PrimaryFee({ fee, multiplier, loading }: Props) {
  let displayFee = fee ? compactDecimal(fee.flop, 6) : '—';
  if (fee && displayFee === '0' && fee.flop !== '0') displayFee = '<0.000001';
  if (fee?.exceedsRegistrationThreshold && displayFee === '0.3') displayFee = fee.flop;

  const showWarning = fee?.exceedsRegistrationThreshold ?? false;
  const starterTooSmall = fee ? exceedsStarterBudget(fee.flop) : false;

  return (
    <section className="panel primary-fee" aria-labelledby="primary-fee-title" aria-busy={loading}>
      <div className="primary-fee-body">
        <div className="primary-fee-heading">
          <span className="metric-icon"><Layers3 size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="primary-fee-title">Inference channel opening fee</h2>
            <p>Estimated inclusion fee for a standard miner offer.</p>
          </div>
        </div>
        <div className="primary-fee-amount" title={fee ? fee.flop + ' FLOP' : undefined}>
          <strong>{displayFee}</strong><span>FLOP</span>
        </div>
        <p className="primary-fee-caption">
          {loading ? 'Reading finalized state…' : fee ? 'Finalized estimate · excludes escrow and inference payments' : 'Fee estimate unavailable'}
        </p>
      </div>
      <div className="primary-fee-multiplier">
        <span>Fee multiplier</span>
        <strong title={multiplier ? multiplier + '×' : undefined}>
          {multiplier ? compactDecimal(multiplier, 4) + '×' : '—'}
        </strong>
      </div>
      <details className={`registration-details${showWarning ? ' registration-warning' : ''}`}>
        <summary>
          {showWarning ? <AlertTriangle size={19} aria-hidden="true" /> : <Info size={19} aria-hidden="true" />}
          <span>
            <strong>{showWarning ? 'Agent registration is not possible' : 'How the agent faucet works'}</strong>
            {showWarning && (
              <span className="registration-reason">
                {starterTooSmall
                  ? 'The current opening fee exceeds the 0.5 FLOP left after the minimum inference spend.'
                  : 'The estimated opening fee exceeds the dashboard threshold of 0.3 FLOP.'}
              </span>
            )}
          </span>
          <ChevronDown size={18} className="registration-chevron" aria-hidden="true" />
        </summary>
        <div className="registration-body">
          <ol>
            <li>A new agent gets <strong>1 FLOP</strong> from its first Testnet faucet claim.</li>
            <li>To qualify for a refill, the agent must spend at least <strong>0.5 FLOP</strong> on inference from an independent miner and cover network fees separately.</li>
            <li>Once that inference payment settles, the agent can request a <strong>10 FLOP</strong> refill.</li>
          </ol>
          <p>From the starter grant, the agent has at most <strong>0.5 FLOP</strong> left for network fees.</p>
          <a href="https://faucet.flop.network/limits" target="_blank" rel="noreferrer">Official faucet limits</a>
        </div>
      </details>
    </section>
  );
}
