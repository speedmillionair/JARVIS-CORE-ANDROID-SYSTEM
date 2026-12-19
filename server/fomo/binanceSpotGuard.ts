import crypto from 'crypto';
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

export function buildBinanceOrderIdempotencyKey(signal: FomoParsedSignal): string {
  const symbol = signal.tokenSymbol ? `${signal.tokenSymbol}USDT` : 'UNKNOWN';
  const raw = `${signal.dedupKey}|BINANCE_SPOT|${signal.side}|${symbol}|${signal.exitScope}`;
  return `jrv_${crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 28)}`;
}

/**
 * Future Binance Spot-only safety guard (DRY-RUN ONLY).
 * Never calls Binance API, never reads Binance keys, and never executes real trades.
 */
export function evaluateBinanceSpotGuard(
  signal: FomoParsedSignal,
  options?: { isDuplicateOrder?: boolean }
): BinanceSpotGuardDecision {
  const blockedReasons: string[] = [];
  const orderIdempotencyKey = buildBinanceOrderIdempotencyKey(signal);
  let resolvedSellQty: number | null = null;

  if (options?.isDuplicateOrder || signal.classification === 'DUPLICATE') {
    blockedReasons.push('Duplicate signal/order blocked by idempotency key.');
  }
  if (signal.timeAssessment === 'STALE' || signal.classification === 'STALE') {
    blockedReasons.push('Signal is STALE and cannot be executed.');
  }
  if (
    signal.timeAssessment === 'CLOCK_SKEW_UNVERIFIED' ||
    signal.classification === 'CLOCK_SKEW_UNVERIFIED'
  ) {
    blockedReasons.push('Signal failed clock-skew check (CLOCK_SKEW_UNVERIFIED).');
  }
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

  // Strict SELL exitScope and available balance verification
  if (signal.side === 'SELL') {
    if (signal.exitScope === 'UNKNOWN') {
      blockedReasons.push('Incomplete SELL: exitScope is UNKNOWN (never assumes 100% close).');
    } else if (signal.exitScope === 'FULL') {
      if (signal.availableBalanceQty === null || signal.availableBalanceQty <= 0) {
        blockedReasons.push('FULL SELL blocked: available token balance is unknown or zero.');
      } else {
        resolvedSellQty = signal.availableBalanceQty;
      }
    } else if (signal.exitScope === 'PARTIAL_PERCENT') {
      if (
        signal.exitPercent === null ||
        signal.exitPercent <= 0 ||
        signal.exitPercent > 100
      ) {
        blockedReasons.push('PARTIAL_PERCENT SELL blocked: exitPercent must be in (0, 100].');
      } else if (signal.availableBalanceQty === null || signal.availableBalanceQty <= 0) {
        blockedReasons.push('PARTIAL_PERCENT SELL blocked: available token balance is unknown or zero.');
      } else {
        resolvedSellQty = Number((signal.availableBalanceQty * (signal.exitPercent / 100)).toFixed(8));
      }
    } else if (signal.exitScope === 'PARTIAL_QTY') {
      if (signal.exitQty === null || signal.exitQty <= 0) {
        blockedReasons.push('PARTIAL_QTY SELL blocked: exitQty must be positive.');
      } else if (signal.availableBalanceQty === null || signal.availableBalanceQty <= 0) {
        blockedReasons.push('PARTIAL_QTY SELL blocked: available token balance is unknown or zero.');
      } else if (signal.exitQty > signal.availableBalanceQty) {
        blockedReasons.push(
          `PARTIAL_QTY SELL blocked: requested qty (${signal.exitQty}) exceeds available balance (${signal.availableBalanceQty}).`
        );
      } else {
        resolvedSellQty = signal.exitQty;
      }
    } else if (signal.exitScope === 'PARTIAL_USD') {
      if (signal.tradeValueUsd === null || signal.tradeValueUsd <= 0) {
        blockedReasons.push('PARTIAL_USD SELL blocked: tradeValueUsd must be positive.');
      } else if (signal.availableQuoteUsd === null || signal.availableQuoteUsd <= 0) {
        blockedReasons.push('PARTIAL_USD SELL blocked: available quote balance (USD) is unknown or zero.');
      } else if (signal.tradeValueUsd > signal.availableQuoteUsd) {
        blockedReasons.push(
          `PARTIAL_USD SELL blocked: requested USD (${signal.tradeValueUsd}) exceeds available balance (${signal.availableQuoteUsd}).`
        );
      }
    }
  }

  const allowed = blockedReasons.length === 0;

  return {
    allowedForFutureExecution: allowed,
    mode: 'DRY_RUN_ONLY',
    executedLiveOrder: false,
    orderIdempotencyKey,
    prohibitedFeatures: [...BINANCE_PROHIBITED_FEATURES],
    blockedReasons,
    candidateOrder:
      allowed && signal.tokenSymbol && (signal.side === 'BUY' || signal.side === 'SELL')
        ? {
            venue: 'BINANCE_SPOT',
            symbol: `${signal.tokenSymbol}USDT`,
            side: signal.side,
            quoteOrderQtyUsd: signal.tradeValueUsd,
            exitScope: signal.side === 'SELL' ? signal.exitScope : null,
            exitPercent: signal.side === 'SELL' ? signal.exitPercent : null,
            resolvedSellQty: signal.side === 'SELL' ? resolvedSellQty : null,
            contractAddress: signal.contractAddress,
            network: signal.network,
            sourceTrader: signal.matchedWatchHandle ?? signal.traderHandle ?? 'unknown',
            sourceDedupKey: signal.dedupKey,
            orderIdempotencyKey,
          }
        : null,
  };
}
