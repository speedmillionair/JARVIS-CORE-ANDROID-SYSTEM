export type FomoTraderVerificationStatus =
  | 'UNVERIFIED'
  | 'PENDING_ONCHAIN_PROOF'
  | 'VERIFIED';

export interface FomoTraderWatchItem {
  handle: string;
  displayName: string;
  aliases: string[];
  verificationStatus: FomoTraderVerificationStatus;
  wallets: {
    solana: string | null;
    evm: string | null;
  };
  walletProofSource: string | null;
  verificationNote: string;
  enabled: boolean;
  addedAt: string;
}

export type FomoSignalSource =
  | 'official_fomo_api'
  | 'android_notification'
  | 'fomoapi_io'
  | 'onchain_verifier'
  | 'test_synthetic';

export type FomoMarketType = 'SPOT' | 'PERP' | 'FUTURES' | 'UNKNOWN';

export type FomoTradeSide = 'BUY' | 'SELL' | 'UNKNOWN';

export type FomoTimeAssessment =
  | 'FRESH'
  | 'STALE'
  | 'CLOCK_SKEW_UNVERIFIED'
  | 'MISSING';

export type FomoExitScope =
  | 'FULL'
  | 'PARTIAL_PERCENT'
  | 'PARTIAL_QTY'
  | 'PARTIAL_USD'
  | 'UNKNOWN';

export type FomoSignalClassification =
  | 'VALID_SPOT_BUY'
  | 'VALID_SPOT_SELL'
  | 'PERP'
  | 'FUTURES'
  | 'STALE'
  | 'CLOCK_SKEW_UNVERIFIED'
  | 'UNKNOWN'
  | 'DUPLICATE'
  | 'UNVERIFIED';

export interface FomoRawSignalInput {
  source: FomoSignalSource;
  receivedAtIso?: string;
  externalEventId?: string | null;
  rawText?: string | null;
  payload?: Record<string, unknown> | null;
  traderHandle?: string | null;
  side?: string | null;
  tokenSymbol?: string | null;
  contractAddress?: string | null;
  network?: string | null;
  tradeValueUsd?: number | string | null;
  eventTimestampIso?: string | null;
  notificationPostTimeIso?: string | null;
  tradeEventTimeIso?: string | null;
  clientObservedStale?: boolean | null;
  clientTimeAssessment?: string | null;
  exitScope?: string | null;
  exitPercent?: number | string | null;
  exitQty?: number | string | null;
  availableBalanceQty?: number | string | null;
  availableQuoteUsd?: number | string | null;
  marketType?: string | null;
  isTest?: boolean;
  testRunId?: string | null;
}

export interface FomoParsedSignal {
  dedupKey: string;
  externalEventId: string | null;
  source: FomoSignalSource;
  traderHandle: string | null;
  matchedWatchHandle: string | null;
  traderVerified: boolean;
  side: FomoTradeSide;
  tokenSymbol: string | null;
  contractAddress: string | null;
  network: string | null;
  tradeValueUsd: number | null;
  eventTimestampIso: string | null;
  notificationPostTimeIso: string | null;
  tradeEventTimeIso: string | null;
  timeAssessment: FomoTimeAssessment;
  timeLagMs: number | null;
  clientObservedStale: boolean;
  clientTimeAssessment: string | null;
  exitScope: FomoExitScope;
  exitPercent: number | null;
  exitQty: number | null;
  availableBalanceQty: number | null;
  availableQuoteUsd: number | null;
  receivedAtIso: string;
  marketType: FomoMarketType;
  classification: FomoSignalClassification;
  eligibleForSpotCopy: boolean;
  reasons: string[];
  isTest: boolean;
}

export interface FomoConnectorPriorityItem {
  priority: number;
  channel: FomoSignalSource;
  label: string;
  status: 'unavailable' | 'awaiting_api_key' | 'awaiting_device_or_secret' | 'configured' | 'verification_only';
  detail: string;
}

export interface FomoConnectorStatus {
  engine: 'FOMO_WHALE_COPY_ENGINE';
  phase: 'phase_2_connector_and_ingestion';
  liveFeedConnected: boolean;
  tradingExecutionEnabled: false;
  phoneRequiredForServerIngestion: false;
  webhookSecretConfigured: boolean;
  fomoApiKeyConfigured: boolean;
  binanceSpotCopyMode: 'DRY_RUN_BLUEPRINT_ONLY';
  priorities: FomoConnectorPriorityItem[];
  watchlistCount: number;
  verifiedTradersCount: number;
  storageMode: 'reused_execution_logs_pending_schema_approval';
}

export type BinanceProhibitedFeature =
  | 'FUTURES'
  | 'PERP'
  | 'MARGIN'
  | 'LEVERAGE'
  | 'SHORT'
  | 'WITHDRAW';

export interface BinanceSpotGuardDecision {
  allowedForFutureExecution: boolean;
  mode: 'DRY_RUN_ONLY';
  executedLiveOrder: false;
  orderIdempotencyKey: string;
  prohibitedFeatures: BinanceProhibitedFeature[];
  blockedReasons: string[];
  candidateOrder: {
    venue: 'BINANCE_SPOT';
    symbol: string;
    side: 'BUY' | 'SELL';
    quoteOrderQtyUsd: number | null;
    exitScope: FomoExitScope | null;
    exitPercent: number | null;
    resolvedSellQty: number | null;
    contractAddress: string | null;
    network: string | null;
    sourceTrader: string;
    sourceDedupKey: string;
    orderIdempotencyKey: string;
  } | null;
}
