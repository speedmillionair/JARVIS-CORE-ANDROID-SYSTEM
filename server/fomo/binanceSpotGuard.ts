import type {
  BinanceProhibitedFeature,
  BinanceSpotGuardDecision,
  FomoParsedSignal,
} from './types.ts';

export const BINANCE_PROHIBITED_FEATURES: BinanceProhibitedFeature[] = [
  'FUTURES',
  'PERP',
  'MARGIN',
  'LEVERAGE',
  'SHORT',
  'WITHDRAW',
];

/**
 * Future Binance Spot-only safety guard (DRY-RUN ONLY in Phase 2).
 * Never calls Binance API, never reads Binance keys, and never executes real trades.
 */
export function evaluateBinanceSpotGuard(
  signal: FomoParsedSignal
): BinanceSpotGuardDecision {
  const blockedReasons: string[] = [];

  if (!signal.eligibleForSpotCopy) {
    blockedReasons.push(`Signal classification '${signal.classification}' is not eligible for Spot copy.`);
  }
  if (!signal.traderVerified) {
    blockedReasons.push('Trader wallet ownership is not verified.');
  }
  if (signal.marketType !== 'SPOT') {
    blockedReasons.push(`Market type '${signal.marketType}' blocked (Binance Spot only).`);
  }
  if (signal.side !== 'BUY' && signal.side !== 'SELL') {
    blockedReasons.push(`Trade side '${signal.side}' blocked.`);
  }
  if (!signal.tokenSymbol) {
    blockedReasons.push('Missing token symbol for Binance Spot pair resolution.');
  }

  const allowed = blockedReasons.length === 0;

  return {
    allowedForFutureExecution: allowed,
    mode: 'DRY_RUN_ONLY',
    executedLiveOrder: false,
    prohibitedFeatures: [...BINANCE_PROHIBITED_FEATURES],
    blockedReasons,
    candidateOrder:
      allowed && signal.tokenSymbol && (signal.side === 'BUY' || signal.side === 'SELL')
        ? {
            venue: 'BINANCE_SPOT',
            symbol: `${signal.tokenSymbol}USDT`,
            side: signal.side,
            quoteOrderQtyUsd: signal.tradeValueUsd,
            contractAddress: signal.contractAddress,
            network: signal.network,
            sourceTrader: signal.matchedWatchHandle ?? signal.traderHandle ?? 'unknown',
            sourceDedupKey: signal.dedupKey,
          }
        : null,
  };
}
