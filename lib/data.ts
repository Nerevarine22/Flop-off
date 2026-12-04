/** Contract for future indexer-backed analytics. Balances stay exact integer strings. */
export interface FinalizedSnapshot { blockHash:string; blockHeight:string; updatedAt:string }
export interface VoucherWallet { address:string; balance:string }
export interface AnalyticsAdapter { getFinalizedSnapshot():Promise<FinalizedSnapshot> }

export interface ChannelOpeningFee {
  flop: string;
  exceedsRegistrationThreshold: boolean;
}
