'use client';

import { useEffect, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { FEE_CATEGORIES, type FeeBreakdown } from '@/lib/fee-breakdown';

const countFormat = new Intl.NumberFormat('en-US');
const percentFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

function FeeCell({ value }: { value: string | null | undefined }) {
  if (value == null) return <td title="No successful fee events in this sample">—</td>;

  const [whole, fraction = ''] = value.split('.');
  const shortFraction = fraction.slice(0, 8).replace(/0+$/, '');
  let display = countFormat.format(BigInt(whole));
  if (shortFraction) display += '.' + shortFraction;
  else if (whole === '0' && fraction) display = '<0.00000001';
  return <td title={value + ' FLOP'}>{display} <span>FLOP</span></td>;
}

export function FeeBreakdownPanel() {
  const [sample, setSample] = useState<FeeBreakdown | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [p95HelpDismissed, setP95HelpDismissed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let nextUpdate: ReturnType<typeof setTimeout>;

    async function load() {
      setLoading(true);
      try {
        const response = await fetch('/api/fee-breakdown', { signal: controller.signal });
        if (!response.ok) throw new Error('Fee breakdown unavailable');
        const data: FeeBreakdown = await response.json();
        if (controller.signal.aborted) return;
        setSample(data);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          nextUpdate = setTimeout(load, 60_000);
        }
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(nextUpdate);
    };
  }, [attempt]);

  let status = 'Loading finalized transactions…';
  if (sample) {
    status = 'Finalized blocks ' + countFormat.format(sample.firstBlock) + '–' +
      countFormat.format(sample.lastBlock) + ' · ' + sample.blockCount + ' blocks';
    if (failed) status += ' · Refresh unavailable';
  } else if (failed) {
    status = 'Finalized fee data is unavailable.';
  }

  return (
    <section className="panel breakdown fee-breakdown" aria-labelledby="breakdown-title">
      <div className="panel-top">
        <div>
          <div className="eyebrow">TRANSACTION COSTS</div>
          <h2 id="breakdown-title">Fee breakdown</h2>
          <p className="muted panel-description">Inclusion fees by transaction type.</p>
        </div>
        <div className="breakdown-status">
          <p role="status">{status}</p>
          {failed && <button type="button" disabled={loading} onClick={() => setAttempt(value => value + 1)}>Retry</button>}
        </div>
      </div>
      <div className="table-scroll" role="region" aria-label="Fee breakdown table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">TRANSACTION TYPE</th>
              <th scope="col">MEDIAN FEE</th>
              <th scope="col" aria-labelledby="p95-fee-label">
                <span id="p95-fee-label">P95 FEE</span>
                <span className="fee-header-help" onPointerEnter={() => setP95HelpDismissed(false)}>
                  <button
                    type="button"
                    aria-label="What is P95 fee?"
                    aria-describedby="p95-fee-help"
                    onFocus={() => setP95HelpDismissed(false)}
                    onClick={() => setP95HelpDismissed(false)}
                    onKeyDown={event => {
                      if (event.key === 'Escape') setP95HelpDismissed(true);
                    }}
                  >
                    <CircleHelp size={14} aria-hidden="true" />
                  </button>
                  <span id="p95-fee-help" role="tooltip" hidden={p95HelpDismissed}>
                    At least 95% of successful transactions of this type paid this fee or less.
                  </span>
                </span>
              </th>
              <th scope="col">TRANSACTIONS</th>
              <th scope="col">FAILURE RATE</th>
            </tr>
          </thead>
          <tbody>
            {FEE_CATEGORIES.map(({ id, label }, index) => {
              const row = sample?.rows.find(({ category }) => category === id);
              return (
                <tr key={id}>
                  <th scope="row">
                    <span className="type-icon" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                    {label}
                  </th>
                  <FeeCell value={row?.medianFlop} />
                  <FeeCell value={row?.p95Flop} />
                  <td>{row ? countFormat.format(row.transactions) : '—'}</td>
                  <td title={row?.failedInclusionFeeFlop != null
                    ? row.failedInclusionFeeFlop + ' FLOP in recorded fees from failed transactions'
                    : undefined}>
                    {row?.transactions ? percentFormat.format(row.failed / row.transactions) : '—'}
                    {!!row?.failed && <span className="failure-count">{row.failed} failed</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="info-line">
        <CircleHelp size={15} aria-hidden="true" />
        <span>Median and P95 use successful transactions with a recorded fee. Counts include successful and failed direct calls. Fees exclude tips, inference payments and refundable escrow.</span>
      </p>
    </section>
  );
}
