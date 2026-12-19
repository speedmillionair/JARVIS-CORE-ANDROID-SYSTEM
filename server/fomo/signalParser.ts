import crypto from 'crypto';
import type {
  FomoMarketType,
  FomoParsedSignal,
  FomoRawSignalInput,
  FomoSignalClassification,
  FomoTradeSide,
  FomoTraderWatchItem,
} from './types.ts';

function normalizeHandle(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/^@+/, '').toLowerCase();
  return cleaned ? cleaned : null;
}

function normalizeTokenSymbol(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/^\$+/, '').toUpperCase();
  if (!cleaned || cleaned.length > 24 || !/^[A-Z0-9._-]+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function normalizeNetwork(value: string | null | undefined): string | null {
  if (!value) return null;
  const lower = value.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('sol')) return 'solana';
  if (lower === 'eth' || lower.includes('ethereum')) return 'ethereum';
  if (lower.includes('base')) return 'base';
  if (lower.includes('bsc') || lower.includes('bnb')) return 'bsc';
  if (lower.includes('arb')) return 'arbitrum';
  if (lower.includes('hyperliquid')) return 'hyperliquid';
  if (lower.includes('robinhood')) return 'robinhood';
  return lower.slice(0, 32);
}

function parseTradeValueUsd(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Number(value.toFixed(2));
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[$,\s]/g, '');
    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) {
      return Number(num.toFixed(2));
    }
  }
  return null;
}

function normalizeTimestampIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value.trim());
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  return null;
}

function inferSide(rawSide: string | null | undefined, rawText: string): FomoTradeSide {
  const s = (rawSide ?? '').trim().toLowerCase();
  if (s === 'buy' || s === 'bought' || s === 'spot_buy' || s === 'open_buy' || s === 'long_spot') {
    return 'BUY';
  }
  if (s === 'sell' || s === 'sold' || s === 'spot_sell' || s === 'close_sell') {
    return 'SELL';
  }
  if (/\b(bought|buy|purchased|added|accumulated|شراء|اشترى)\b/i.test(rawText)) {
    return 'BUY';
  }
  if (/\b(sold|sell|exited|trimmed|dumped|بيع|باع)\b/i.test(rawText)) {
    return 'SELL';
  }
  return 'UNKNOWN';
}

function inferMarketType(
  explicitMarket: string | null | undefined,
  network: string | null,
  rawText: string,
  payload: Record<string, unknown> | null | undefined
): FomoMarketType {
  const m = (explicitMarket ?? '').trim().toLowerCase();
  if (m === 'perp' || m === 'perpetual' || m === 'perps') return 'PERP';
  if (m === 'futures' || m === 'future') return 'FUTURES';
  if (m === 'spot') return 'SPOT';

  const payloadMarket = [
    payload?.marketType,
    payload?.market_type,
    payload?.product,
    payload?.venue,
    payload?.instrumentType,
  ]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .toLowerCase();

  if (/\b(perp|perpetual|perps|leverage|\d+x\s*(long|short)|funding)\b/i.test(`${payloadMarket} ${rawText}`)) {
    return 'PERP';
  }
  if (/\b(futures?|short\s+contract|expiry|quarterly)\b/i.test(`${payloadMarket} ${rawText}`)) {
    return 'FUTURES';
  }
  if (payload?.isPerp === true || payload?.is_perp === true) {
    return 'PERP';
  }
  if (network === 'hyperliquid') {
    // Hyperliquid venues default to perp unless explicitly marked spot
    return payloadMarket.includes('spot') ? 'SPOT' : 'PERP';
  }
  if (/\b(spot|swap|dex)\b/i.test(`${payloadMarket} ${rawText}`)) {
    return 'SPOT';
  }
  return 'UNKNOWN';
}

function extractFromFreeText(rawText: string): {
  traderHandle: string | null;
  tokenSymbol: string | null;
  contractAddress: string | null;
  network: string | null;
  tradeValueUsd: number | null;
} {
  if (!rawText) {
    return {
      traderHandle: null,
      tokenSymbol: null,
      contractAddress: null,
      network: null,
      tradeValueUsd: null,
    };
  }

  const handleMatch = rawText.match(/@([A-Za-z0-9_]{2,40})/);
  const evmMatch = rawText.match(/\b(0x[a-fA-F0-9]{40})\b/);
  const solMatch = rawText.match(/\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/);
  const usdMatch = rawText.match(/\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)/);
  const tokenAfterOfMatch = rawText.match(/\b(?:of|for|on)\s+\$?([A-Za-z][A-Za-z0-9]{1,14})\b/i);
  const dollarTokenMatch = rawText.match(/\$([A-Za-z][A-Za-z0-9]{1,14})\b/);
  const networkMatch = rawText.match(/\b(solana|ethereum|eth|base|bsc|bnb|arbitrum|hyperliquid|robinhood)\b/i);

  let contractAddress: string | null = null;
  if (evmMatch) {
    contractAddress = evmMatch[1];
  } else if (solMatch) {
    contractAddress = solMatch[1];
  }

  const candidateSymbol = dollarTokenMatch?.[1] ?? tokenAfterOfMatch?.[1] ?? null;
  const blockedWords = new Set(['USD', 'USDC', 'USDT', 'SPOT', 'PERP', 'LONG', 'SHORT', 'ON', 'AT', 'IN']);
  const normalizedToken =
    candidateSymbol && !blockedWords.has(candidateSymbol.toUpperCase())
      ? normalizeTokenSymbol(candidateSymbol)
      : null;

  return {
    traderHandle: normalizeHandle(handleMatch?.[1]),
    tokenSymbol: normalizedToken,
    contractAddress,
    network: normalizeNetwork(networkMatch?.[1]),
    tradeValueUsd: usdMatch ? parseTradeValueUsd(usdMatch[1]) : null,
  };
}

export function matchWatchlistTrader(
  traderHandle: string | null,
  watchlist: FomoTraderWatchItem[]
): FomoTraderWatchItem | null {
  const norm = normalizeHandle(traderHandle);
  if (!norm) return null;
  for (const item of watchlist) {
    if (!item.enabled) continue;
    const itemHandle = normalizeHandle(item.handle);
    if (itemHandle === norm) return item;
    if (item.aliases.some((alias) => normalizeHandle(alias) === norm)) {
      return item;
    }
  }
  return null;
}

export function buildFomoSignalDedupKey(params: {
  externalEventId: string | null;
  traderHandle: string | null;
  side: FomoTradeSide;
  tokenSymbol: string | null;
  contractAddress: string | null;
  network: string | null;
  marketType: FomoMarketType;
  tradeValueUsd: number | null;
  eventTimestampIso: string | null;
  isTest: boolean;
  testRunId?: string | null;
}): string {
  const canonical = params.externalEventId
    ? `ext:${params.externalEventId.trim().toLowerCase()}`
    : [
        params.traderHandle ?? 'unknown',
        params.side,
        params.tokenSymbol ?? 'unknown',
        (params.contractAddress ?? '').toLowerCase(),
        params.network ?? 'unknown',
        params.marketType,
        params.tradeValueUsd !== null ? Math.round(params.tradeValueUsd).toString() : 'na',
        params.eventTimestampIso ? params.eventTimestampIso.slice(0, 16) : 'na',
      ].join('|');

  const prefix = params.isTest ? `fomo:test:${params.testRunId ?? 'default'}` : 'fomo:sig';
  const hash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 20);
  return `${prefix}:${hash}`;
}

/**
 * Parses and classifies a raw FOMO trade/notification signal strictly.
 * UNKNOWN, UNVERIFIED, PERP, FUTURES, and DUPLICATE signals are NEVER marked eligibleForSpotCopy.
 */
export function parseAndClassifyFomoSignal(
  input: FomoRawSignalInput,
  watchlist: FomoTraderWatchItem[],
  options?: { isDuplicate?: boolean }
): FomoParsedSignal {
  const receivedAtIso = normalizeTimestampIso(input.receivedAtIso) ?? new Date().toISOString();
  const payload = input.payload && typeof input.payload === 'object' ? input.payload : null;
  const payloadToken =
    payload?.token && typeof payload.token === 'object'
      ? (payload.token as Record<string, unknown>)
      : null;

  const rawText = [
    typeof input.rawText === 'string' ? input.rawText : '',
    typeof payload?.text === 'string' ? payload.text : '',
    typeof payload?.message === 'string' ? payload.message : '',
    typeof payload?.title === 'string' ? payload.title : '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  const textExtracted = extractFromFreeText(rawText);

  const rawHandle =
    input.traderHandle ??
    (typeof payload?.traderHandle === 'string' ? payload.traderHandle : null) ??
    (typeof payload?.handle === 'string' ? payload.handle : null) ??
    (typeof payload?.user === 'string' ? payload.user : null) ??
    textExtracted.traderHandle;

  const traderHandle = normalizeHandle(rawHandle);
  const matched = matchWatchlistTrader(traderHandle, watchlist);
  const traderVerified = Boolean(matched && matched.verificationStatus === 'VERIFIED');

  const tokenSymbol = normalizeTokenSymbol(
    input.tokenSymbol ??
      (typeof payload?.tokenSymbol === 'string' ? payload.tokenSymbol : null) ??
      (typeof payloadToken?.symbol === 'string' ? payloadToken.symbol : null) ??
      (typeof payload?.symbol === 'string' ? payload.symbol : null) ??
      textExtracted.tokenSymbol
  );

  const contractAddress =
    (typeof input.contractAddress === 'string' && input.contractAddress.trim()) ||
    (typeof payload?.contractAddress === 'string' && payload.contractAddress.trim()) ||
    (typeof payloadToken?.address === 'string' && payloadToken.address.trim()) ||
    textExtracted.contractAddress ||
    null;

  const network = normalizeNetwork(
    input.network ??
      (typeof payload?.network === 'string' ? payload.network : null) ??
      (typeof payload?.chain === 'string' ? payload.chain : null) ??
      textExtracted.network
  );

  const tradeValueUsd =
    parseTradeValueUsd(input.tradeValueUsd) ??
    parseTradeValueUsd(payload?.tradeValueUsd) ??
    parseTradeValueUsd(payload?.sizeUsd) ??
    parseTradeValueUsd(payload?.amountUsd) ??
    textExtracted.tradeValueUsd;

  const eventTimestampIso =
    normalizeTimestampIso(input.eventTimestampIso) ??
    normalizeTimestampIso(payload?.eventTimestampIso) ??
    normalizeTimestampIso(payload?.ts) ??
    normalizeTimestampIso(payload?.timestamp) ??
    normalizeTimestampIso(payload?.createdAt) ??
    null;

  const externalEventId =
    (typeof input.externalEventId === 'string' && input.externalEventId.trim()) ||
    (typeof payload?.tradeId === 'string' && payload.tradeId.trim()) ||
    (typeof payload?.eventId === 'string' && payload.eventId.trim()) ||
    (typeof payload?.id === 'string' && payload.id.trim()) ||
    null;

  const rawSide =
    input.side ??
    (typeof payload?.side === 'string' ? payload.side : null) ??
    (typeof payload?.action === 'string' ? payload.action : null);
  const side = inferSide(rawSide, rawText);

  const explicitMarket =
    input.marketType ??
    (typeof payload?.marketType === 'string' ? payload.marketType : null) ??
    (typeof payload?.market_type === 'string' ? payload.market_type : null);
  const marketType = inferMarketType(explicitMarket, network, rawText, payload);

  const isTest = Boolean(input.isTest);
  const dedupKey = buildFomoSignalDedupKey({
    externalEventId,
    traderHandle: matched?.handle ?? traderHandle,
    side,
    tokenSymbol,
    contractAddress,
    network,
    marketType,
    tradeValueUsd,
    eventTimestampIso,
    isTest,
    testRunId: input.testRunId,
  });

  const reasons: string[] = [];
  let classification: FomoSignalClassification;

  if (options?.isDuplicate) {
    classification = 'DUPLICATE';
    reasons.push('Duplicate signal rejected by deterministic dedup key.');
  } else if (marketType === 'PERP') {
    classification = 'PERP';
    reasons.push('Perpetual/leverage trade excluded — Spot only policy.');
  } else if (marketType === 'FUTURES') {
    classification = 'FUTURES';
    reasons.push('Futures trade excluded — Spot only policy.');
  } else if (!matched) {
    classification = 'UNVERIFIED';
    reasons.push('Trader handle is not in the enabled watchlist.');
  } else if (!traderVerified) {
    classification = 'UNVERIFIED';
    reasons.push(
      `Trader @${matched.handle} wallet identity is ${matched.verificationStatus} (usernames alone do not prove wallet ownership).`
    );
  } else if (side === 'UNKNOWN' || !tokenSymbol || marketType === 'UNKNOWN') {
    classification = 'UNKNOWN';
    if (side === 'UNKNOWN') reasons.push('Trade side (BUY/SELL) could not be determined.');
    if (!tokenSymbol) reasons.push('Token symbol could not be extracted.');
    if (marketType === 'UNKNOWN') reasons.push('Market type (SPOT vs PERP/FUTURES) could not be verified.');
  } else if (side === 'BUY') {
    classification = 'VALID_SPOT_BUY';
    reasons.push('Verified trader SPOT BUY signal passed parser validation.');
  } else {
    classification = 'VALID_SPOT_SELL';
    reasons.push('Verified trader SPOT SELL signal passed parser validation.');
  }

  return {
    dedupKey,
    externalEventId,
    source: input.source,
    traderHandle,
    matchedWatchHandle: matched?.handle ?? null,
    traderVerified,
    side,
    tokenSymbol,
    contractAddress,
    network,
    tradeValueUsd,
    eventTimestampIso,
    receivedAtIso,
    marketType,
    classification,
    eligibleForSpotCopy:
      classification === 'VALID_SPOT_BUY' || classification === 'VALID_SPOT_SELL',
    reasons,
    isTest,
  };
}
