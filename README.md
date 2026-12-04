# FLOP Testnet Analytics

A Next.js dashboard for FLOP Testnet. It shows the live fee multiplier, an estimated inference channel opening fee, and a breakdown of actual transaction fees from recent finalized blocks.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Data

`app/api/multiplier/route.ts` connects server-side to `wss://testnet.flop.network`, checks the genesis hash and finalized runtime identity, inspects the finalized runtime metadata for `TransactionPayment.NextFeeMultiplier` and its `FixedU128` type, and reads the value at that same finalized hash. The fixed-point value is formatted with exact integer arithmetic (18 fractional digits). Responses are cached for 60 seconds and the client refreshes once per minute. RPC errors show an unavailable state rather than a fabricated value. The updated timestamp is the server fetch time, not the block time.

`lib/channel-fee.ts` uses `payment_queryFeeDetails` at the same finalized hash to quote the inclusion fee for `ComputeChannel.open_channel_with_offer`, using a standard spot offer with no tip. The estimate covers the base fee, length fee and adjusted weight fee. It excludes escrow and inference payments. The registration warning is a dashboard rule for estimates strictly above 0.3 FLOP and does not check the registration service.

`app/api/fee-breakdown/route.ts` serves a rolling sample of up to 40 recent finalized blocks. The server verifies network identity and runtime metadata, reads the contiguous range at a bounded request rate, caches per-block observations and shares one refresh across clients. The table covers direct signed calls for channel opening, settlement, timeout refunds and native FLOP transfers. Wrapped calls such as batches are excluded because their fees are charged to the outer call. Transaction counts and failure rates use `System.ExtrinsicSuccess` and `System.ExtrinsicFailed`. Median and nearest-rank P95 use successful calls with `TransactionFeePaid`, subtract tips, and retain integer precision. Fees from failed calls are tracked separately. A dash indicates no observed fee or no transactions for the rate, depending on the column. The fee breakdown and opening quote refresh independently, so each can have a different finalized block.

Network reference: https://github.com/flop-labs/network/blob/main/networks/testnet.md
Explorer: https://testnet.flopscan.io
Faucet limits: https://faucet.flop.network/limits
