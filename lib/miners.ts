export interface MinerReservation {
  channel: string;
  rate: bigint;
  lapsesAt: number;
}

export interface MinerRegistration {
  address: string;
  active: boolean;
  calibration?: { rate: bigint; acceptedAt: number };
  reservations?: MinerReservation[];
}

export interface MinerActivityRow {
  address: string;
  reservations: number;
  capacity: string;
  reserved: string;
  utilization: number;
}

export interface MinerActivity {
  block: number;
  hash: string;
  blockTime: string;
  registered: number;
  calibrated: number;
  working: number;
  idle: number;
  other: number;
  reservations: number;
  capacity: string;
  idleCapacity: string;
  reserved: string;
  utilization: number | null;
  busiest: MinerActivityRow[];
}

export interface MinerActivityResponse {
  data: MinerActivity;
  stale: boolean;
}

// FLOP's published H100 calibration example, in reference work units per second.
export const H100_REFERENCE_RATE = 400_000n;
export const H100_REFERENCE_URL = 'https://docs.flop.network/docs/protocol-parameters#miners';

export function h100EquivalentTenths(rate: bigint) {
  return (rate * 10n + H100_REFERENCE_RATE / 2n) / H100_REFERENCE_RATE;
}

function utilization(reserved: bigint, capacity: bigint) {
  return Number(reserved * 10_000n / capacity) / 100;
}

export function summarizeMiners(registrations: MinerRegistration[], block: number, leaseBlocks: number) {
  let capacity = 0n;
  let idleCapacity = 0n;
  let reserved = 0n;
  let reservations = 0;
  let calibrated = 0;
  const withReservations: MinerActivityRow[] = [];

  for (const miner of registrations) {
    const calibration = miner.calibration;
    if (!miner.active || !calibration || calibration.rate <= 0n ||
      calibration.acceptedAt > block || block - calibration.acceptedAt >= leaseBlocks) continue;

    calibrated++;
    capacity += calibration.rate;
    const live = (miner.reservations ?? []).filter(reservation => reservation.lapsesAt > block && reservation.rate > 0n);
    if (!live.length) {
      idleCapacity += calibration.rate;
      continue;
    }

    const minerReserved = live.reduce((sum, reservation) => sum + reservation.rate, 0n);
    reserved += minerReserved;
    reservations += live.length;
    withReservations.push({
      address: miner.address,
      reservations: live.length,
      capacity: calibration.rate.toString(),
      reserved: minerReserved.toString(),
      utilization: utilization(minerReserved, calibration.rate),
    });
  }

  withReservations.sort((left, right) => {
    const a = BigInt(left.reserved);
    const b = BigInt(right.reserved);
    return a === b ? left.address.localeCompare(right.address) : a > b ? -1 : 1;
  });

  return {
    registered: registrations.length,
    calibrated,
    working: withReservations.length,
    idle: calibrated - withReservations.length,
    other: registrations.length - calibrated,
    reservations,
    capacity: capacity.toString(),
    idleCapacity: idleCapacity.toString(),
    reserved: reserved.toString(),
    utilization: capacity > 0n ? utilization(reserved, capacity) : null,
    busiest: withReservations.slice(0, 10),
  };
}
