'use client';

import { useEffect, useState } from 'react';
import { Activity, ArrowUpRight, ChevronDown, CircleHelp, Cpu, Hourglass, LoaderCircle, Users } from 'lucide-react';
import { H100_REFERENCE_RATE, H100_REFERENCE_URL, h100EquivalentTenths, type MinerActivityResponse } from '@/lib/miners';

const integer = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const utcTime = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
});

function displayRate(rate: string) {
  return integer.format(BigInt(rate));
}

function displayPercent(value: number | null | undefined) {
  return value == null ? '—' : percent.format(value) + '%';
}

function displayH100Equivalent(rate: string) {
  const raw = BigInt(rate);
  const tenths = h100EquivalentTenths(raw);
  if (raw > 0n && tenths === 0n) return '<0.1';
  const whole = integer.format(tenths / 10n);
  const fraction = tenths % 10n;
  return '≈ ' + (fraction === 0n ? whole : whole + '.' + fraction);
}

export function MinerActivityPanel() {
  const [snapshot, setSnapshot] = useState<MinerActivityResponse | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    async function load() {
      try {
        const response = await fetch('/api/miners', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('Finalized miner activity unavailable');
        const view: MinerActivityResponse = await response.json();
        if (controller.signal.aborted) return;
        setSnapshot(view);
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 60_000);
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [attempt]);

  const data = snapshot?.data;
  const idleCapacity = data?.idleCapacity;
  const stale = status === 'error' || !!snapshot?.stale;
  const metrics = [
    { label: 'Working', value: data?.working, hint: 'With live inference reservations', icon: Activity, tone: 'working' },
    { label: 'Idle', value: data?.idle, hint: 'Calibrated, no live reservation', icon: Hourglass, tone: 'idle' },
    { label: 'Other registered', value: data?.other, hint: 'Inactive or no current calibration', icon: Users, tone: 'other' },
    { label: 'Capacity reserved', value: displayPercent(data?.utilization), hint: 'Share of calibrated Gₙ/s', icon: Cpu, tone: 'capacity' },
  ];

  function retry() {
    setStatus('loading');
    setAttempt(value => value + 1);
  }

  return (
    <section className="panel breakdown miner-panel" id="miners" aria-labelledby="miner-title">
      <div className="panel-top">
        <div>
          <h2 id="miner-title">
            Idle miner capacity
            {idleCapacity != null && (
              <span className="miner-h100-headline">
                <span className="sr-only">equivalent to </span>
                {displayH100Equivalent(idleCapacity)} NVIDIA H100
              </span>
            )}
          </h2>
          <p className="muted panel-description">Live inference reservations and calibrated compute capacity.</p>
        </div>
        <div className="breakdown-status miner-status">
          <p role="status" title={data?.hash}>
            {status === 'loading' && <LoaderCircle className="voucher-spinner" size={15} aria-hidden="true" />}
            {data ? 'Finalized block #' + integer.format(data.block)
              : status === 'error' ? 'Miner data is temporarily unavailable.' : 'Reading finalized miner activity…'}
          </p>
          {data && <time dateTime={data.blockTime}>{utcTime.format(new Date(data.blockTime))} UTC</time>}
          {stale && <span className="miner-stale">{data ? 'Latest refresh unavailable' : ''}</span>}
          {stale && status !== 'loading' && <button type="button" onClick={retry}>Retry</button>}
        </div>
      </div>

      <dl className="miner-metrics">
        {metrics.map(({ label, value, hint, icon: Icon, tone }) => (
          <div className="miner-metric" key={label}>
            <span className={'miner-icon miner-icon-' + tone}><Icon size={18} aria-hidden="true" /></span>
            <div>
              <dt>{label}</dt>
              <dd><strong>{typeof value === 'number' ? integer.format(value) : value ?? '—'}</strong><span>{hint}</span></dd>
            </div>
          </div>
        ))}
      </dl>

      <div className="miner-overview">
        <div>
          <div className="miner-overview-heading">
            <h3>Miner status</h3>
            {data && <span>{integer.format(data.registered)} registered</span>}
          </div>
          <div className="miner-meter" aria-hidden="true">
            {data && data.registered > 0 && <>
              <span className="miner-meter-working" style={{ flexGrow: data.working }} />
              <span className="miner-meter-idle" style={{ flexGrow: data.idle }} />
              <span className="miner-meter-other" style={{ flexGrow: data.other }} />
            </>}
          </div>
          <p>{data ? integer.format(data.calibrated) + ' active registrations with current calibration' : 'Awaiting finalized miner counts'}</p>
        </div>
        <div>
          <div className="miner-overview-heading">
            <h3>Reserved compute capacity</h3>
            {data && <span>{integer.format(data.reservations)} live reservations</span>}
          </div>
          <div className="miner-meter" aria-hidden="true">
            {data?.utilization != null && <span className="miner-meter-working" style={{ width: Math.min(data.utilization, 100) + '%' }} />}
          </div>
          <p>{data ? displayRate(data.reserved) + ' of ' + displayRate(data.capacity) + ' Gₙ/s reserved' : 'Awaiting finalized capacity data'}</p>
          <p className="miner-idle-power">
            Idle miner capacity
            <strong>{idleCapacity != null ? displayRate(idleCapacity) + ' Gₙ/s' : '—'}</strong>
          </p>
        </div>
      </div>

      <details className="miner-rankings">
        <summary>Top miners by reserved capacity <ChevronDown size={16} aria-hidden="true" /></summary>
        {data?.busiest.length ? (
          <div className="table-scroll" role="region" aria-label="Top miners by reserved capacity" tabIndex={0}>
            <table>
              <thead><tr><th scope="col">MINER</th><th scope="col">RESERVATIONS</th><th scope="col">RESERVED Gₙ/s</th><th scope="col">CALIBRATED Gₙ/s</th><th scope="col">CAPACITY RESERVED</th></tr></thead>
              <tbody>
                {data.busiest.map(miner => (
                  <tr key={miner.address}>
                    <th scope="row">
                      <a className="voucher-address" href={'https://testnet.flopscan.io/account/' + miner.address}
                        title={miner.address} target="_blank" rel="noreferrer">
                        <span aria-hidden="true">{miner.address.slice(0, 10) + '…' + miner.address.slice(-6)}</span>
                        <span className="sr-only">{miner.address}</span><ArrowUpRight size={14} aria-hidden="true" />
                      </a>
                    </th>
                    <td>{integer.format(miner.reservations)}</td>
                    <td>{displayRate(miner.reserved)}</td>
                    <td>{displayRate(miner.capacity)}</td>
                    <td>{displayPercent(miner.utilization)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="miner-empty muted">{data ? 'No live reservations in this snapshot.' : 'Miner rankings are unavailable while the snapshot loads.'}</p>}
      </details>

      <div className="info-line miner-note">
        <CircleHelp size={15} aria-hidden="true" />
        <div>
          <p>Working and idle describe on-chain reservations among active registrations with current calibration. GPU usage and operator uptime are unmeasured.</p>
          <div className="miner-references">
            <a href="https://testnet.flopscan.io/markets" target="_blank" rel="noreferrer">FLOPScan market <ArrowUpRight size={13} aria-hidden="true" /></a>
            <a href="https://flop.trackingport.com/miners" target="_blank" rel="noreferrer">TrackingPort settlement activity <ArrowUpRight size={13} aria-hidden="true" /></a>
            <a href={H100_REFERENCE_URL} target="_blank" rel="noreferrer">H100 reference · {integer.format(H100_REFERENCE_RATE)} Gₙ/s <ArrowUpRight size={13} aria-hidden="true" /></a>
          </div>
        </div>
      </div>
    </section>
  );
}
