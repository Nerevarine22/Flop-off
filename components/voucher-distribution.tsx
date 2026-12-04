'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, LoaderCircle, Search } from 'lucide-react';
import { formatVouchers, VOUCHER_CATEGORIES, type VoucherCategory, type VoucherView } from '@/lib/vouchers';

const integer = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const scanTime = new Intl.DateTimeFormat('en-GB', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
});
const EXPLORER = 'https://testnet.flopscan.io';
const segmentColors = ['#05bed9', '#388be0', '#a1baff', '#455670'];

function showPercent(value: number) {
  return value > 0 && value < 0.01 ? '<0.01%' : percent.format(value) + '%';
}

function WalletBalance({ raw }: { raw: string }) {
  return <span title={formatVouchers(raw)}>{formatVouchers(raw, 6)}</span>;
}

function WalletLink({ address }: { address: string }) {
  return (
    <a className="voucher-address" href={EXPLORER + '/account/' + address} target="_blank" rel="noreferrer">
      <span>{address}</span><ArrowUpRight size={14} aria-hidden="true" />
    </a>
  );
}

export function VoucherDistribution() {
  const [category, setCategory] = useState<VoucherCategory>('agent');
  const [page, setPage] = useState(1);
  const [entry, setEntry] = useState('');
  const [wallet, setWallet] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'loading' | 'indexing' | 'ready' | 'error'>('loading');
  const [result, setResult] = useState<{ view: VoucherView; query: string } | null>(null);
  const tableRegion = useRef<HTMLDivElement>(null);
  const data = result?.view.category === category ? result.view : null;
  const searchView = result?.query === wallet ? result.view : null;
  const search = searchView?.search;

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    async function load() {
      let delay = 60_000;
      try {
        const params = new URLSearchParams({ category, page: String(page), wallet });
        const response = await fetch('/api/vouchers?' + params, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 202) {
          setState('indexing');
          delay = 4000;
          return;
        }
        if (!response.ok) throw new Error('Voucher snapshot unavailable');
        const view: VoucherView = await response.json();
        if (controller.signal.aborted) return;
        setResult({ view, query: wallet });
        setState('ready');
        if (view.refreshing) delay = 8000;
      } catch {
        if (!controller.signal.aborted) setState('error');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, delay);
      }
    }

    setState('loading');
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [category, page, wallet, attempt]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = entry.trim();
    if (query === wallet) setAttempt(value => value + 1);
    else setWallet(query);
  }

  const maxBucket = data ? Math.max(1, ...data.summary.histogram.map(bucket => bucket.count)) : 1;
  const rows = data?.wallets ?? [];
  const hasHolders = !!data?.summary.holders;
  const hasRows = rows.length > 0;
  const zeroBlockRewardSupply = data?.category === 'miner-block-rewards' && data.summary.total === '0';
  const busy = state === 'loading' || state === 'indexing' || !!data?.refreshing || (!data && state !== 'error');
  const showPlaceholder = !data && busy;
  function changePage(nextPage: number) {
    setPage(nextPage);
    if (tableRegion.current) tableRegion.current.scrollTop = 0;
  }
  let status = state === 'indexing' ? 'Scanning finalized voucher balances…' : 'Loading voucher distribution…';
  if (data) {
    status = 'Finalized block #' + integer.format(data.block);
    if (data.refreshing || state === 'indexing') status += ' · Refreshing';
    else if (state === 'loading') status += ' · Loading…';
    if (data.refreshFailed || state === 'error') status += ' · Latest refresh unavailable';
  } else if (state === 'error') {
    status = 'Finalized voucher data is temporarily unavailable.';
  }

  return (
    <section className="panel breakdown voucher-section" aria-labelledby="voucher-title">
      <div className="panel-top">
        <div>
          <h2 id="voucher-title">Something is off with the voucher distribution</h2>
          <p className="muted panel-description">On-chain balances and wallet rankings.</p>
        </div>
        <div className="breakdown-status">
          <p className="voucher-status" role="status" title={data?.hash}>
            {busy && <LoaderCircle className="voucher-spinner" size={15} aria-hidden="true" />}
            {status}
          </p>
          {state === 'error' && <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button>}
          <p className="voucher-scan-time">
            {data && <time dateTime={data.updatedAt}>Scanned {scanTime.format(new Date(data.updatedAt))} UTC</time>}
          </p>
        </div>
      </div>

      <div className="voucher-content">
        <div className="voucher-categories" role="group" aria-label="Voucher category">
          {VOUCHER_CATEGORIES.map(item => (
            <button type="button" key={item.id} aria-pressed={category === item.id} onClick={() => {
              setCategory(item.id);
              changePage(1);
            }}>{item.label}</button>
          ))}
        </div>

        <dl className="voucher-metrics-grid">
          <div><dt>Outstanding vouchers</dt><dd>{data ? <WalletBalance raw={data.summary.total} /> : '—'}</dd></div>
          <div><dt>Wallets with a balance</dt><dd>{data ? integer.format(data.summary.holders) : '—'}</dd></div>
          <div><dt>Top 10 share</dt><dd>{data?.summary.holders ? showPercent(data.summary.top10Share) : '—'}</dd></div>
          <div><dt>Wallets with 100+</dt><dd>{data ? integer.format(data.summary.holders100) : '—'}</dd></div>
        </dl>

        <div className="voucher-charts">
          <div>
            <h3>Balance distribution</h3>
            <ul className="voucher-histogram" aria-label="Wallets by voucher balance">
              {data?.summary.histogram.map(bucket => (
                <li key={bucket.label}>
                  <span>{bucket.label}</span>
                  <div className="voucher-bar" aria-hidden="true">
                    <div style={{ width: (bucket.count / maxBucket * 100) + '%' }} />
                  </div>
                  <strong>{integer.format(bucket.count)}</strong>
                </li>
              ))}
              {showPlaceholder && Array.from({ length: 6 }, (_, index) => (
                <li key={index} className="voucher-loading-bar" aria-hidden="true" />
              ))}
            </ul>
          </div>
          <div className="voucher-concentration">
            <h3>Holder concentration</h3>
            {hasHolders && data ? <>
              <div className="voucher-stack" aria-hidden="true">
                {data.summary.concentration.map((part, index) => (
                  <span key={part.label} style={{ flexGrow: part.share, background: segmentColors[index] }} />
                ))}
              </div>
              <ul className="voucher-legend">
                {data.summary.concentration.map((part, index) => (
                  <li key={part.label}>
                    <i style={{ background: segmentColors[index] }} aria-hidden="true" />
                    <span>{part.label}</span><strong>{showPercent(part.share)}</strong>
                  </li>
                ))}
              </ul>
            </> : data && (
              <p className="muted voucher-empty">
                {zeroBlockRewardSupply
                  ? 'On-chain supply is 0 at this finalized block. Miner Inference vouchers are tracked in a separate tab.'
                  : 'No outstanding vouchers in this category.'}
              </p>
            )}
          </div>
        </div>

        <div className="voucher-toolbar">
          <h3>Holder leaderboard</h3>
          <form onSubmit={submitSearch} className="voucher-search">
            <input type="search" aria-label="Wallet address" placeholder="Search all voucher categories"
              value={entry} onChange={event => setEntry(event.target.value)} maxLength={80} />
            <button type="submit"><Search size={15} aria-hidden="true" /> Find</button>
          </form>
        </div>
        {wallet && (
          <div className="voucher-search-result" role="status">
            {searchView && (search?.status === 'found' || search?.status === 'missing') ? (
              <>
                <div className="voucher-search-heading">
                  <WalletLink address={search.address} />
                  <span>Balances at finalized block #{integer.format(searchView.block)}</span>
                </div>
                <dl className="voucher-search-balances">
                  {search.balances.map(balance => (
                    <div key={balance.category}>
                      <dt>{VOUCHER_CATEGORIES.find(item => item.id === balance.category)?.label}</dt>
                      <dd>
                        <strong><WalletBalance raw={balance.balance} /></strong> vouchers
                        {balance.rank != null && balance.percentile != null && (
                          <span className="voucher-search-rank">
                            Rank #{integer.format(balance.rank)} · {showPercent(balance.percentile)} percentile
                          </span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )
              : search?.status === 'invalid' ? 'Enter a valid SS58 or 32-byte hex address.'
              : state === 'error' ? 'Wallet lookup unavailable.' : 'Looking up wallet…'}
          </div>
        )}
      </div>

      <div ref={tableRegion} className="table-scroll voucher-table" role="region" aria-label="Voucher holder leaderboard"
        aria-busy={showPlaceholder || state === 'loading'} tabIndex={0}>
        <table>
          <thead><tr><th scope="col">RANK</th><th scope="col">WALLET ADDRESS</th><th scope="col">VOUCHERS</th><th scope="col">SHARE OF TOTAL</th></tr></thead>
          <tbody>
            {rows.map(item => (
              <tr key={item.address}>
                <th scope="row">#{integer.format(item.rank)}</th>
                <td><WalletLink address={item.address} /></td>
                <td><WalletBalance raw={item.balance} /></td>
                <td>{showPercent(item.share)}</td>
              </tr>
            ))}
            {!hasRows && (
              <tr><td colSpan={4} className="voucher-table-message">
                {data ? (zeroBlockRewardSupply
                  ? 'No wallets hold block reward vouchers at this finalized block.'
                  : 'No positive-balance wallets at this block.')
                  : state === 'error' ? 'Wallet rankings are unavailable.' : 'Loading wallet rankings…'}
                {showPlaceholder && (
                  <div className="voucher-loading-rows" aria-hidden="true"><i /><i /><i /></div>
                )}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="voucher-pagination">
        <span>{data && (hasRows
          ? integer.format(rows[0].rank) + '–' + integer.format(rows[rows.length - 1].rank) + ' of ' + integer.format(data.summary.holders) + ' wallets'
          : '0 wallets')}</span>
        <div>
          <button type="button" aria-label="Previous page" disabled={state === 'loading' || !data || data.page <= 1}
            onClick={() => data && changePage(data.page - 1)}><ChevronLeft size={16} /> Previous</button>
          <button type="button" aria-label="Next page" disabled={state === 'loading' || !data || data.page >= data.pages}
            onClick={() => data && changePage(data.page + 1)}>Next <ChevronRight size={16} /></button>
        </div>
      </div>
    </section>
  );
}
