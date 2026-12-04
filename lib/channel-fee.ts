import type { ApiDecoration } from '@polkadot/api/types';
import type { WsProvider } from '@polkadot/api';
import type { RuntimeVersion } from '@polkadot/types/interfaces';

const ZERO_32 = `0x${'00'.repeat(32)}`;
const ZERO_64 = `0x${'00'.repeat(64)}`;

export async function quoteChannelOpeningFee(
  provider: WsProvider,
  at: ApiDecoration<'promise'>,
  finalizedHash: string,
  genesisHash: string,
  runtimeVersion: RuntimeVersion,
) {
  const pallet = at.registry.metadata.pallets.find(({ name }) => name.eq('ComputeChannel'));
  if (!pallet?.calls.isSome) throw new Error('ComputeChannel metadata unavailable');

  const { variants } = at.registry.lookup.getSiType(pallet.calls.unwrap().type).def.asVariant;
  const method = variants.find(({ name }) => name.eq('open_channel_with_offer'));
  if (!method) throw new Error('Standard offer channel call unavailable');

  const openChannel = at.registry.findMetaCall(Uint8Array.of(pallet.index.toNumber(), method.index.toNumber()));
  // Fixed-size fields for a standard spot offer. The quote only uses dispatch weight and encoded length.
  const offer = {
    miner: ZERO_32,
    modelHash: ZERO_32,
    precision: 'BF16',
    enclaveKey: ZERO_32,
    minEscrow: 0,
    sla: { maxTurns: 1, maxDuration: 1200, reattestEvery: 0 },
    capacityHint: 1,
    expiry: 0,
    nonce: 0,
    forward: null,
  };
  const extrinsic = at.tx(openChannel(offer, ZERO_64, ZERO_32, ZERO_32, ZERO_32, 0, ZERO_64, 'Standard'));
  // signFake only fills the signed envelope for accurate fee sizing. No key or submission is involved.
  extrinsic.signFake(ZERO_32, {
    blockHash: genesisHash,
    genesisHash,
    runtimeVersion,
    era: at.registry.createType('ExtrinsicEra', 0),
    nonce: 0,
    tip: 0,
  });

  const details = await provider.send<{ inclusionFee: Record<string, unknown> | null }>(
    'payment_queryFeeDetails', [extrinsic.toHex(), finalizedHash],
  );
  const fee = details?.inclusionFee;
  if (!fee) throw new Error('Channel inclusion fee unavailable');

  return [fee.baseFee, fee.lenFee, fee.adjustedWeightFee].reduce<bigint>((sum, amount) => {
    if (typeof amount !== 'string' || !/^(?:0x[0-9a-f]+|\d+)$/i.test(amount)) {
      throw new Error('Unexpected channel inclusion fee format');
    }
    return sum + BigInt(amount);
  }, 0n);
}
