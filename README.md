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

`app/api/miners/route.ts` reads miner registrations, calibration leases, and inference capacity reservations at the same finalized block. An active registration with a current positive calibration and a live reservation is counted as working. Without a live reservation it counts as idle. Expired reservations and calibrations are excluded at their block boundary. Capacity utilization divides total reserved Gₙ/s by the total calibrated Gₙ/s in this group, including idle miners. These are on-chain reservation metrics. GPU utilization, endpoint uptime and recent settlement counts are separate measurements. The server caches each complete snapshot for two minutes and labels the previous snapshot if a refresh fails.

Idle miner capacity sums the calibrated caps of miners with no live reservation. The H100 equivalent divides that sum by the [FLOP documentation's H100 example](https://docs.flop.network/docs/protocol-parameters#miners) of 400,000 Gₙ/s per GPU. This is an approximate capacity conversion.

`app/api/vouchers/route.ts` reads the Testnet campaign and instrument descriptors from finalized runtime storage, then indexes `Assets.Account` and `Holder.BalancesOnHold` for all three instruments at the same finalized hash. Each complete scan reconciles exact integer totals with `Assets.Asset` issuance. Balances use the Testnet voucher denomination of 18 decimal places. The dashboard counts positive-balance addresses and shows a histogram, concentration, the top ten, paginated remaining holders, and lookup by SS58 or hex account ID. Tied balances share a percentile and rank in account-ID order.

The voucher API saves a complete scan as `.data/flop-testnet-vouchers-v1.json` when running locally. The file contains the finalized block and exact balances as integer strings. It is excluded from Git. On restart, the server restores that file before answering wallet requests and verifies the recorded issuance against the stored balances. The first scan with no saved file can take one to two minutes. Later refreshes begin on demand at most once per hour and keep the previous snapshot visible until a new complete scan is saved.

### Deploy on Vercel

1. Import the repository as a Next.js project and keep Fluid Compute enabled. The voucher route uses Next.js `after()` to finish the scan after sending the HTTP response, with up to 300 seconds for the invocation.
2. Connect a **private** Vercel Blob store and make its `BLOB_READ_WRITE_TOKEN` available to the deployment. The server reads and writes `flop-testnet-vouchers-v1.json` in the store. It uses a conditional lease in the same store to coordinate scans across instances.
3. To make the first deployment show data immediately, upload a completed local `.data/flop-testnet-vouchers-v1.json` to the connected private store at the root with the same filename. With an empty store, the first visitor triggers the initial scan. After that, the JSON survives function restarts and deployments.
4. To collect site visits, open the project's **Analytics** tab, select **Enable**, and deploy the updated app. See the [Vercel Web Analytics quickstart](https://vercel.com/docs/analytics/quickstart).

Network reference: https://github.com/flop-labs/network/blob/main/networks/testnet.md
Explorer: https://testnet.flopscan.io
Faucet limits: https://faucet.flop.network/limits
