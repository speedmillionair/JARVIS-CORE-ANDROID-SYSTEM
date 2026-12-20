import type {
  DemoOrder,
  DemoPortfolio,
  DemoPosition,
  DemoRiskCheckResult,
} from './types.ts';

export function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

export function round10(value: number): number {
  return Math.round((value + Number.EPSILON) * 10_000_000_000) / 10_000_000_000;
}

export function computeBuyExecutedPrice(quotedPriceUsd: number, slippageBps: number): number {
  return round10(quotedPriceUsd * (1 + slippageBps / 10_000));
}

export function computeSellExecutedPrice(quotedPriceUsd: number, slippageBps: number): number {
  return round10(quotedPriceUsd * (1 - slippageBps / 10_000));
}

export function computeFeeUsd(notionalUsd: number, feeBps: number): number {
  return round4(notionalUsd * (feeBps / 10_000));
}

export function computeSlTpPrices(
  executedEntryPriceUsd: number,
  defaultSlPct: number,
  defaultTpPct: number
): { stopLossPrice: number; takeProfitPrice: number } {
  return {
    stopLossPrice: round10(executedEntryPriceUsd * (1 - defaultSlPct / 100)),
    takeProfitPrice: round10(executedEntryPriceUsd * (1 + defaultTpPct / 100)),
  };
}

export function computeUnrealizedPnlUsd(
  markPriceUsd: number,
  entryPriceUsd: number,
  remainingQty: number
): number {
  return round4((markPriceUsd - entryPriceUsd) * remainingQty);
}

export interface BuyRiskEvaluationInput {
  portfolio: DemoPortfolio;
  symbol: string;
  requestedUsd: number;
  quotedPriceUsd: number;
  openPositionsCount: number;
  lastFilledBuyAtIso: string | null;
  nowMs?: number;
}

/**
 * Pure pre-trade risk check mirroring PostgreSQL demo_execute_buy_atomic() rules.
 * Used both for deterministic unit tests and by the in-memory atomic test adapter.
 */
export function evaluateDemoBuyRisk(input: BuyRiskEvaluationInput): DemoRiskCheckResult {
  const {
    portfolio,
    symbol,
    requestedUsd,
    quotedPriceUsd,
    openPositionsCount,
    lastFilledBuyAtIso,
  } = input;
  const nowMs = input.nowMs ?? Date.now();

  const executedPriceUsd =
    Number.isFinite(quotedPriceUsd) && quotedPriceUsd > 0
      ? computeBuyExecutedPrice(quotedPriceUsd, portfolio.slippageBps)
      : 0;
  const feeUsd =
    Number.isFinite(requestedUsd) && requestedUsd > 0
      ? computeFeeUsd(requestedUsd, portfolio.feeBps)
      : 0;
  const totalCostUsd = round4(
    (Number.isFinite(requestedUsd) && requestedUsd > 0 ? requestedUsd : 0) + feeUsd
  );

  if (!Number.isFinite(quotedPriceUsd) || quotedPriceUsd <= 0) {
    return {
      allowed: false,
      blockedReason: 'PRICE_UNAVAILABLE: invalid or missing market price.',
      computedFeeUsd: 0,
      computedExecutedPriceUsd: 0,
      computedTotalCostUsd: 0,
    };
  }

  if (!Number.isFinite(requestedUsd) || requestedUsd <= 0) {
    return {
      allowed: false,
      blockedReason: 'INVALID_AMOUNT: requested USD must be positive.',
      computedFeeUsd: 0,
      computedExecutedPriceUsd: executedPriceUsd,
      computedTotalCostUsd: 0,
    };
  }

  if (requestedUsd > portfolio.maxPositionUsd) {
    return {
      allowed: false,
      blockedReason: `RISK_MAX_POSITION: requested $${requestedUsd.toFixed(2)} exceeds max_position_usd ($${portfolio.maxPositionUsd.toFixed(2)}).`,
      computedFeeUsd: feeUsd,
      computedExecutedPriceUsd: executedPriceUsd,
      computedTotalCostUsd: totalCostUsd,
    };
  }

  const maxRiskUsd = round4(portfolio.availableCashUsd * (portfolio.maxRiskPerTradePct / 100));
  const tradeRiskAtSlUsd = round4(requestedUsd * (portfolio.defaultSlPct / 100));
  if (tradeRiskAtSlUsd > maxRiskUsd) {
    return {
      allowed: false,
      blockedReason: `RISK_PER_TRADE_EXCEEDED: stop-loss risk exceeds ${portfolio.maxRiskPerTradePct}% of available cash.`,
      computedFeeUsd: feeUsd,
      computedExecutedPriceUsd: executedPriceUsd,
      computedTotalCostUsd: totalCostUsd,
    };
  }

  const dailyLossLimit = round4(portfolio.startingBalanceUsd * (portfolio.maxDailyLossPct / 100));
  if (portfolio.dailyRealizedPnlUsd <= -1 * dailyLossLimit) {
    return {
      allowed: false,
      blockedReason: `RISK_DAILY_LOSS_LIMIT: daily realized loss reached -${portfolio.maxDailyLossPct}% limit.`,
      computedFeeUsd: feeUsd,
      computedExecutedPriceUsd: executedPriceUsd,
      computedTotalCostUsd: totalCostUsd,
    };
  }

  if (openPositionsCount >= portfolio.maxOpenPositions) {
    return {
      allowed: false,
      blockedReason: `RISK_MAX_OPEN_POSITIONS: reached limit (${portfolio.maxOpenPositions}).`,
      computedFeeUsd: feeUsd,
      computedExecutedPriceUsd: executedPriceUsd,
      computedTotalCostUsd: totalCostUsd,
    };
  }

  if (portfolio.cooldownSeconds > 0 && lastFilledBuyAtIso) {
    const lastBuyMs = Date.parse(lastFilledBuyAtIso);
    if (Number.isFinite(lastBuyMs)) {
      const elapsedSeconds = (nowMs - lastBuyMs) / 1000;
      if (elapsedSeconds < portfolio.cooldownSeconds) {
        return {
          allowed: false,
          blockedReason: `RISK_COOLDOWN: ${symbol.toUpperCase()} buy cooldown (${portfolio.cooldownSeconds}s) active.`,
          computedFeeUsd: feeUsd,
          computedExecutedPriceUsd: executedPriceUsd,
          computedTotalCostUsd: totalCostUsd,
        };
      }
    }
  }

  if (totalCostUsd > portfolio.availableCashUsd) {
    return {
      allowed: false,
      blockedReason: `INSUFFICIENT_CASH: cost $${totalCostUsd.toFixed(4)} exceeds available_cash_usd $${portfolio.availableCashUsd.toFixed(4)}.`,
      computedFeeUsd: feeUsd,
      computedExecutedPriceUsd: executedPriceUsd,
      computedTotalCostUsd: totalCostUsd,
    };
  }

  return {
    allowed: true,
    blockedReason: null,
    computedFeeUsd: feeUsd,
    computedExecutedPriceUsd: executedPriceUsd,
    computedTotalCostUsd: totalCostUsd,
  };
}

export function findLastFilledBuyAt(orders: DemoOrder[], portfolioId: string, symbol: string): string | null {
  const targetSymbol = symbol.toUpperCase();
  let latestMs = -Infinity;
  let latestIso: string | null = null;
  for (const order of orders) {
    if (
      order.portfolioId === portfolioId &&
      order.symbol === targetSymbol &&
      order.side === 'BUY' &&
      order.status === 'FILLED'
    ) {
      const ts = Date.parse(order.createdAt);
      if (Number.isFinite(ts) && ts > latestMs) {
        latestMs = ts;
        latestIso = order.createdAt;
      }
    }
  }
  return latestIso;
}

export function countOpenPositions(positions: DemoPosition[], portfolioId: string): number {
  let count = 0;
  for (const pos of positions) {
    if (pos.portfolioId === portfolioId && pos.status === 'OPEN') {
      count += 1;
    }
  }
  return count;
}
