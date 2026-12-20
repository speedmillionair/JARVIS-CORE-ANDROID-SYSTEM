import type {
  BinanceSpotGuardDecision,
  FomoExitScope,
  FomoParsedSignal,
} from '../fomo/types.ts';

export const DEMO_DRY_RUN_ONLY = true as const;
export const DEMO_BINANCE_PRIMARY_BASE = 'https://data-api.binance.vision';
export const DEMO_BINANCE_FALLBACK_BASE = 'https://api.binance.com';
export const DEMO_DEFAULT_SLIPPAGE_BPS = 15;
export const DEMO_DEFAULT_FEE_BPS = 10;

export type DemoPositionStatus = 'OPEN' | 'CLOSED';
export type DemoOrderSide = 'BUY' | 'SELL';
export type DemoOrderStatus = 'FILLED' | 'BLOCKED' | 'REJECTED';
export type DemoCloseReason =
  | 'SIGNAL_SELL'
  | 'STOP_LOSS'
  | 'TAKE_PROFIT'
  | 'MANUAL_CLOSE';

export interface DemoPortfolio {
  id: string;
  ownerId: string;
  label: string;
  isTest: boolean;
  autoExecuteFromFomo: boolean;
  startingBalanceUsd: number;
  availableCashUsd: number;
  dailyRealizedPnlUsd: number;
  dailyPnlDate: string;
  maxRiskPerTradePct: number;
  maxPositionUsd: number;
  maxOpenPositions: number;
  maxDailyLossPct: number;
  feeBps: number;
  slippageBps: number;
  defaultSlPct: number;
  defaultTpPct: number;
  cooldownSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface DemoPortfolioPatch {
  label?: string;
  autoExecuteFromFomo?: boolean;
  maxRiskPerTradePct?: number;
  maxPositionUsd?: number;
  maxOpenPositions?: number;
  maxDailyLossPct?: number;
  feeBps?: number;
  slippageBps?: number;
  defaultSlPct?: number;
  defaultTpPct?: number;
  cooldownSeconds?: number;
}

export interface DemoPosition {
  id: string;
  ownerId: string;
  portfolioId: string;
  symbol: string;
  baseAsset: string;
  network: string | null;
  contractAddress: string | null;
  status: DemoPositionStatus;
  initialQty: number;
  remainingQty: number;
  entryPriceUsd: number;
  entryNotionalUsd: number;
  entryFeeUsd: number;
  entrySlippageBps: number;
  stopLossPrice: number | null;
  takeProfitPrice: number | null;
  lastPriceUsd: number | null;
  lastPriceAt: string | null;
  unrealizedPnlUsd: number;
  realizedPnlUsd: number;
  totalFeesUsd: number;
  closeReason: DemoCloseReason | null;
  sourceTrader: string | null;
  sourceDedupKey: string | null;
  orderIdempotencyKey: string;
  isTest: boolean;
  openedAt: string;
  closedAt: string | null;
  updatedAt: string;
}

export interface DemoOrder {
  id: string;
  ownerId: string;
  portfolioId: string;
  positionId: string | null;
  symbol: string;
  side: DemoOrderSide;
  exitScope: FomoExitScope | null;
  requestedUsd: number | null;
  requestedQty: number | null;
  executedQty: number;
  quotedPriceUsd: number | null;
  executedPriceUsd: number | null;
  feeUsd: number;
  slippageBps: number;
  realizedPnlUsd: number;
  status: DemoOrderStatus;
  blockedReason: string | null;
  priceSource: string | null;
  sourceDedupKey: string | null;
  orderIdempotencyKey: string;
  rawLogId: string | null;
  parsedLogId: string | null;
  isTest: boolean;
  createdAt: string;
}

export interface DemoPriceQuote {
  symbol: string;
  baseAsset: string;
  priceUsd: number;
  source: 'binance_public_vision' | 'binance_public_api' | 'test_quote';
  fetchedAtIso: string;
  cached: boolean;
}

export type DemoPriceFetcher = (symbolOrBase: string) => Promise<DemoPriceQuote | null>;

export interface DemoRiskCheckResult {
  allowed: boolean;
  blockedReason: string | null;
  computedFeeUsd: number;
  computedExecutedPriceUsd: number;
  computedTotalCostUsd: number;
}

export interface DemoAtomicBuyInput {
  ownerId: string;
  isTest: boolean;
  symbol: string;
  baseAsset: string;
  network: string | null;
  contractAddress: string | null;
  requestedUsd: number;
  quotedPriceUsd: number;
  priceSource: string;
  sourceTrader: string | null;
  sourceDedupKey: string | null;
  orderIdempotencyKey: string;
  rawLogId?: string | null;
  parsedLogId?: string | null;
}

export interface DemoAtomicSellInput {
  ownerId: string;
  isTest: boolean;
  symbol: string;
  positionId: string | null;
  exitScope: FomoExitScope;
  exitPercent: number | null;
  exitQty: number | null;
  exitUsd: number | null;
  quotedPriceUsd: number;
  priceSource: string;
  closeReason: DemoCloseReason;
  sourceDedupKey: string | null;
  orderIdempotencyKey: string;
  rawLogId?: string | null;
  parsedLogId?: string | null;
}

export interface DemoExecutionResult {
  attempted: boolean;
  status: 'FILLED' | 'BLOCKED' | 'SKIPPED' | 'ERROR';
  duplicate: boolean;
  mode: 'DRY_RUN_ONLY';
  executedLiveOrder: false;
  isTest: boolean;
  orderId: string | null;
  positionId: string | null;
  positionStatus: DemoPositionStatus | null;
  closeReason: DemoCloseReason | null;
  symbol: string | null;
  executedQty: number | null;
  remainingQty: number | null;
  quotedPriceUsd: number | null;
  executedPriceUsd: number | null;
  feeUsd: number | null;
  realizedPnlUsd: number | null;
  stopLossPrice: number | null;
  takeProfitPrice: number | null;
  availableCashUsd: number | null;
  reason: string | null;
  priceSource: string | null;
}

export interface DemoTickItemResult {
  positionId: string;
  symbol: string;
  priceUsd: number | null;
  priceSource: string | null;
  action: 'UPDATED' | 'STOP_LOSS_CLOSED' | 'TAKE_PROFIT_CLOSED' | 'PRICE_UNAVAILABLE' | 'ERROR';
  unrealizedPnlUsd: number | null;
  realizedPnlUsd: number | null;
  detail: string | null;
}

export interface DemoTickResult {
  ok: boolean;
  mode: 'DRY_RUN_ONLY';
  executedLiveOrder: false;
  isTest: boolean;
  checkedPositions: number;
  updatedPositions: number;
  closedBySl: number;
  closedByTp: number;
  unavailablePrices: number;
  results: DemoTickItemResult[];
  note: string;
  schemaMissing?: boolean;
}

export interface DemoSummary {
  mode: 'DRY_RUN_ONLY';
  executedLiveOrder: false;
  isTest: boolean;
  monitoringCaveat: string;
  portfolio: DemoPortfolio;
  openPositionsCount: number;
  closedPositionsCount: number;
  openMarketValueUsd: number;
  totalEquityUsd: number;
  totalUnrealizedPnlUsd: number;
  totalRealizedPnlUsd: number;
  totalFeesUsd: number;
  totalReturnPct: number;
  winRatePct: number | null;
  winningTradesCount: number;
  losingTradesCount: number;
  recentOrdersCount: number;
}

export interface DemoExecuteFomoSignalInput {
  store: DemoStoreAdapter;
  ownerId: string;
  parsed: FomoParsedSignal;
  spotGuard: BinanceSpotGuardDecision;
  rawLogId?: string | null;
  parsedLogId?: string | null;
  priceFetcher?: DemoPriceFetcher;
  forceTestPortfolio?: boolean;
  allowTestExecution?: boolean;
}

export interface DemoStoreAdapter {
  readonly kind: 'supabase' | 'memory_atomic';
  getOrInitPortfolio(ownerId: string, isTest: boolean): Promise<DemoPortfolio>;
  updatePortfolioConfig(
    ownerId: string,
    isTest: boolean,
    patch: DemoPortfolioPatch
  ): Promise<DemoPortfolio>;
  listPositions(
    ownerId: string,
    isTest: boolean,
    status?: DemoPositionStatus
  ): Promise<DemoPosition[]>;
  listOrders(ownerId: string, isTest: boolean, limit?: number): Promise<DemoOrder[]>;
  getPositionById(
    ownerId: string,
    positionId: string,
    isTest: boolean
  ): Promise<DemoPosition | null>;
  executeBuyAtomic(input: DemoAtomicBuyInput): Promise<DemoExecutionResult>;
  executeSellAtomic(input: DemoAtomicSellInput): Promise<DemoExecutionResult>;
  updatePositionMarkPrice(
    ownerId: string,
    positionId: string,
    isTest: boolean,
    priceUsd: number,
    unrealizedPnlUsd: number,
    atIso: string
  ): Promise<void>;
  resetTestPortfolio(ownerId: string): Promise<DemoPortfolio>;
}
