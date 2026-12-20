import {
  DEMO_BINANCE_FALLBACK_BASE,
  DEMO_BINANCE_PRIMARY_BASE,
  type DemoPriceQuote,
} from './types.ts';

const PRICE_CACHE_TTL_MS = 10_000;
const PRICE_FETCH_TIMEOUT_MS = 6_000;
const MAX_CACHE_ENTRIES = 200;

interface CacheEntry {
  quote: DemoPriceQuote;
  expiresAt: number;
}

const priceCache = new Map<string, CacheEntry>();

/**
 * Normalizes a token symbol or pair into a strict Binance Spot USDT pair.
 * Only alphanumeric uppercase tickers are permitted; returns null on invalid input.
 */
export function normalizeBinanceUsdtSymbol(rawSymbol: string): {
  pair: string;
  baseAsset: string;
} | null {
  const cleaned = rawSymbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleaned || cleaned.length > 20) {
    return null;
  }

  let baseAsset = cleaned;
  let pair = cleaned;

  if (cleaned.endsWith('USDT') && cleaned.length > 4) {
    baseAsset = cleaned.slice(0, -4);
  } else {
    pair = `${cleaned}USDT`;
  }

  if (!/^[A-Z0-9]{1,16}$/.test(baseAsset) || !/^[A-Z0-9]{2,20}USDT$/.test(pair)) {
    return null;
  }

  return { pair, baseAsset };
}

function pruneCacheIfNeeded(nowMs: number): void {
  if (priceCache.size <= MAX_CACHE_ENTRIES) return;
  for (const [key, entry] of priceCache.entries()) {
    if (entry.expiresAt <= nowMs) {
      priceCache.delete(key);
    }
  }
  if (priceCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = priceCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      priceCache.delete(oldestKey);
    }
  }
}

async function fetchFromBinanceEndpoint(
  baseUrl: string,
  source: 'binance_public_vision' | 'binance_public_api',
  pair: string,
  baseAsset: string
): Promise<DemoPriceQuote | null> {
  const url = `${baseUrl}/api/v3/ticker/price?symbol=${encodeURIComponent(pair)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(PRICE_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    return null;
  }

  const data = (await res.json()) as { symbol?: unknown; price?: unknown };
  if (typeof data.price !== 'string' && typeof data.price !== 'number') {
    return null;
  }

  const parsedPrice = Number(data.price);
  if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
    return null;
  }

  return {
    symbol: pair,
    baseAsset,
    priceUsd: parsedPrice,
    source,
    fetchedAtIso: new Date().toISOString(),
    cached: false,
  };
}

/**
 * Fetches live Spot USDT price strictly from Binance Public API (read-only, zero API keys).
 * Tries data-api.binance.vision first, then falls back to api.binance.com.
 * Never fabricates prices; returns null if unavailable or unknown pair.
 */
export async function fetchBinancePublicSpotPrice(
  symbolOrBase: string,
  options?: { bypassCache?: boolean }
): Promise<DemoPriceQuote | null> {
  const normalized = normalizeBinanceUsdtSymbol(symbolOrBase);
  if (!normalized) {
    return null;
  }

  const nowMs = Date.now();
  if (!options?.bypassCache) {
    const cached = priceCache.get(normalized.pair);
    if (cached && cached.expiresAt > nowMs) {
      return { ...cached.quote, cached: true };
    }
  }

  const endpoints: Array<{
    baseUrl: string;
    source: 'binance_public_vision' | 'binance_public_api';
  }> = [
    { baseUrl: DEMO_BINANCE_PRIMARY_BASE, source: 'binance_public_vision' },
    { baseUrl: DEMO_BINANCE_FALLBACK_BASE, source: 'binance_public_api' },
  ];

  for (const endpoint of endpoints) {
    try {
      const quote = await fetchFromBinanceEndpoint(
        endpoint.baseUrl,
        endpoint.source,
        normalized.pair,
        normalized.baseAsset
      );
      if (quote) {
        priceCache.set(normalized.pair, {
          quote,
          expiresAt: Date.now() + PRICE_CACHE_TTL_MS,
        });
        pruneCacheIfNeeded(Date.now());
        return quote;
      }
    } catch {
      // Try next read-only public endpoint
    }
  }

  return null;
}

export function clearDemoPriceCache(): void {
  priceCache.clear();
}
