'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { FeeBreakdownPanel } from '@/components/fee-breakdown-panel';
import { MinerActivityPanel } from '@/components/miner-activity-panel';
import { PrimaryFee } from '@/components/primary-fee';
import { VoucherDistribution } from '@/components/voucher-distribution';
import type { ChannelOpeningFee } from '@/lib/data';

type LiveFee = {
  multiplier: string;
  channelOpeningFee: ChannelOpeningFee | null;
  finalizedBlock: string;
  updatedAt: string;
};

function Mark() {
  return <div className="mark" aria-hidden="true"><i /><i /><i /><i /><i /><i /></div>;
}

export default function Page() {
  const [live, setLive] = useState<LiveFee | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/multiplier', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('Live fee unavailable');
        const data: LiveFee = await response.json();
        if (!controller.signal.aborted) setLive(data);
      } catch {
        if (!controller.signal.aborted) setLive(null);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    const timer = setInterval(load, 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  const fee = live?.channelOpeningFee ?? null;
  let headline = 'FLOP Testnet Analytics';
  if (fee) {
    headline = fee.exceedsRegistrationThreshold
      ? 'Something is off with the FLOP testnet'
      : 'FLOP testnet is back to normal';
  }

  return (
    <>
      <header className="topbar">
        <div className="top-inner">
          <a className="brand" href="#overview"><Mark /><span>FLOP <b>/</b> <small>TESTNET ANALYTICS</small></span></a>
          <div className="header-status">
            <span className="badge"><span className="status-dot" /> TESTNET</span>
            <span className="header-divider" />
            <span>Finalized block <strong>{live ? Number(live.finalizedBlock).toLocaleString('en-US') : '—'}</strong></span>
            <span className="header-divider" />
            <span>Updated <strong>{live ? new Date(live.updatedAt).toLocaleTimeString('en-GB', { timeZone: 'UTC' }) + ' UTC' : '—'}</strong></span>
          </div>
        </div>
      </header>
      <main id="overview">
        <div className="intro">
          <div>
            <h1 aria-live="polite">{headline}</h1>
            <p>Live estimates and finalized transaction fees on FLOP Testnet.</p>
          </div>
        </div>
        <PrimaryFee fee={fee} multiplier={live?.multiplier} loading={loading} />
        <FeeBreakdownPanel />
        <MinerActivityPanel />
        <VoucherDistribution />
        <section className="panel testnet-issues" aria-labelledby="testnet-issues-title">
          <h2 id="testnet-issues-title">What’s wrong with the FLOP testnet?</h2>
          <ul>
            <li><strong>Expensive onboarding.</strong> New agents receive 1 FLOP, but network fees can exceed the starter grant before they complete their first inference.</li>
            <li><strong>Underused compute.</strong> Blockchain congestion can coexist with substantial unreserved miner capacity.</li>
            <li><strong>Uneven voucher distribution.</strong> A small group of wallets holds a disproportionate share of Agent vouchers, raising questions about the fairness of reward distribution.</li>
          </ul>
        </section>
        <footer>
          <div className="footer-brand"><Mark /><span>FLOP <small>TESTNET ANALYTICS</small></span></div>
          <div>
            <a href="https://testnet.flopscan.io" target="_blank" rel="noreferrer">Explorer <ArrowUpRight size={13} /></a>
            <a href="https://faucet.flop.network/limits" target="_blank" rel="noreferrer">Faucet limits <ArrowUpRight size={13} /></a>
          </div>
        </footer>
      </main>
    </>
  );
}
