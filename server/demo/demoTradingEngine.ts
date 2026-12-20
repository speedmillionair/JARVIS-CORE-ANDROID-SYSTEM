import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FomoExitScope } from '../fomo/types.ts';
import {
  fetchBinancePublicSpotPrice,
  normalizeBinanceUsdtSymbol,
} from './cryptoPriceFeed.ts';
import {
  computeFeeUsd,
  computeSellExecutedPrice,
  computeSlTpPrices,
  computeUnrealizedPnlUsd,
  countOpenPositions,
  evaluateDemoBuyRisk,
  findLastFilledBuyAt,
  round10,
  round4,
} from './demoRiskEngine.ts';
import {
  DEMO_DEFAULT_FEE_BPS,
  DEMO_DEFAULT_SLIPPAGE_BPS,
  type DemoAtomicBuyInput,
  type DemoAtomicSellInput,
  type DemoCloseReason,
  type DemoExecuteFomoSignalInput,
  type DemoExecutionResult,
  type DemoOrder,
  type DemoPortfolio,
  type DemoPortfolioPatch,
  type DemoPosition,
  type DemoPositionStatus,
  type DemoPriceFetcher,
  type DemoStoreAdapter,
  type DemoSummary,
  type DemoTickItemResult,
  type DemoTickResult,
} from './types.ts';

export const DEMO_MONITORING_CAVEAT =
  'SL/TP evaluation runs on server scheduler ticks, incoming FOMO webhooks, and manual /api/demo/tick calls. It does NOT run 24/7 while Cloud Run is scaled to zero.';

export const DEMO_DEFAULT_STARTING_BALANCE_USD = 10_000;

function toNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toNullableNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function isDemoSchemaMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code : '';
  const msg = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    msg.includes('demo_portfolios') && msg.includes('does not exist') ||
    msg.includes('demo_execute_buy_atomic') && msg.includes('could not find')
  );
}

function mapPortfolioRow(row: Record<string, unknown>): DemoPortfolio {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    label: String(row.label ?? 'Main Demo Portfolio'),
    isTest: Boolean(row.is_test),
    autoExecuteFromFomo: Boolean(row.auto_execute_from_fomo),
    startingBalanceUsd: toNum(row.starting_balance_usd, DEMO_DEFAULT_STARTING_BALANCE_USD),
    availableCashUsd: toNum(row.available_cash_usd, DEMO_DEFAULT_STARTING_BALANCE_USD),
    dailyRealizedPnlUsd: toNum(row.daily_realized_pnl_usd, 0),
    dailyPnlDate: String(row.daily_pnl_date ?? new Date().toISOString().slice(0, 10)),
    maxRiskPerTradePct: toNum(row.max_risk_per_trade_pct, 2),
    maxPositionUsd: toNum(row.max_position_usd, 500),
    maxOpenPositions: Math.max(1, Math.floor(toNum(row.max_open_positions, 5))),
    maxDailyLossPct: toNum(row.max_daily_loss_pct, 5),
    feeBps: Math.max(0, Math.floor(toNum(row.fee_bps, DEMO_DEFAULT_FEE_BPS))),
    slippageBps: Math.max(0, Math.floor(toNum(row.slippage_bps, DEMO_DEFAULT_SLIPPAGE_BPS))),
    defaultSlPct: toNum(row.default_sl_pct, 5),
    defaultTpPct: toNum(row.default_tp_pct, 10),
    cooldownSeconds: Math.max(0, Math.floor(toNum(row.cooldown_seconds, 60))),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPositionRow(row: Record<string, unknown>): DemoPosition {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    portfolioId: String(row.portfolio_id),
    symbol: String(row.symbol),
    baseAsset: String(row.base_asset),
    network: typeof row.network === 'string' ? row.network : null,
    contractAddress: typeof row.contract_address === 'string' ? row.contract_address : null,
    status: row.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
    initialQty: toNum(row.initial_qty),
    remainingQty: toNum(row.remaining_qty),
    entryPriceUsd: toNum(row.entry_price_usd),
    entryNotionalUsd: toNum(row.entry_notional_usd),
    entryFeeUsd: toNum(row.entry_fee_usd),
    entrySlippageBps: Math.floor(toNum(row.entry_slippage_bps)),
    stopLossPrice: toNullableNum(row.stop_loss_price),
    takeProfitPrice: toNullableNum(row.take_profit_price),
    lastPriceUsd: toNullableNum(row.last_price_usd),
    lastPriceAt: typeof row.last_price_at === 'string' ? row.last_price_at : null,
    unrealizedPnlUsd: toNum(row.unrealized_pnl_usd),
    realizedPnlUsd: toNum(row.realized_pnl_usd),
    totalFeesUsd: toNum(row.total_fees_usd),
    closeReason:
      row.close_reason === 'SIGNAL_SELL' ||
      row.close_reason === 'STOP_LOSS' ||
      row.close_reason === 'TAKE_PROFIT' ||
      row.close_reason === 'MANUAL_CLOSE'
        ? row.close_reason
        : null,
    sourceTrader: typeof row.source_trader === 'string' ? row.source_trader : null,
    sourceDedupKey: typeof row.source_dedup_key === 'string' ? row.source_dedup_key : null,
    orderIdempotencyKey: String(row.order_idempotency_key),
    isTest: Boolean(row.is_test),
    openedAt: String(row.opened_at),
    closedAt: typeof row.closed_at === 'string' ? row.closed_at : null,
    updatedAt: String(row.updated_at),
  };
}

function mapOrderRow(row: Record<string, unknown>): DemoOrder {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    portfolioId: String(row.portfolio_id),
    positionId: typeof row.position_id === 'string' ? row.position_id : null,
    symbol: String(row.symbol),
    side: row.side === 'SELL' ? 'SELL' : 'BUY',
    exitScope:
      row.exit_scope === 'FULL' ||
      row.exit_scope === 'PARTIAL_PERCENT' ||
      row.exit_scope === 'PARTIAL_QTY' ||
      row.exit_scope === 'PARTIAL_USD' ||
      row.exit_scope === 'UNKNOWN'
        ? row.exit_scope
        : null,
    requestedUsd: toNullableNum(row.requested_usd),
    requestedQty: toNullableNum(row.requested_qty),
    executedQty: toNum(row.executed_qty),
    quotedPriceUsd: toNullableNum(row.quoted_price_usd),
    executedPriceUsd: toNullableNum(row.executed_price_usd),
    feeUsd: toNum(row.fee_usd),
    slippageBps: Math.floor(toNum(row.slippage_bps)),
    realizedPnlUsd: toNum(row.realized_pnl_usd),
    status:
      row.status === 'FILLED' || row.status === 'BLOCKED' || row.status === 'REJECTED'
        ? row.status
        : 'REJECTED',
    blockedReason: typeof row.blocked_reason === 'string' ? row.blocked_reason : null,
    priceSource: typeof row.price_source === 'string' ? row.price_source : null,
    sourceDedupKey: typeof row.source_dedup_key === 'string' ? row.source_dedup_key : null,
    orderIdempotencyKey: String(row.order_idempotency_key),
    rawLogId: typeof row.raw_log_id === 'string' ? row.raw_log_id : null,
    parsedLogId: typeof row.parsed_log_id === 'string' ? row.parsed_log_id : null,
    isTest: Boolean(row.is_test),
    createdAt: String(row.created_at),
  };
}

export function validateDemoPortfolioPatch(raw: Record<string, unknown>): {
  valid: boolean;
  patch: DemoPortfolioPatch;
  error?: string;
} {
  const patch: DemoPortfolioPatch = {};

  if (raw.label !== undefined) {
    if (typeof raw.label !== 'string' || raw.label.trim().length < 2 || raw.label.trim().length > 80) {
      return { valid: false, patch, error: 'label must be a string between 2 and 80 characters.' };
    }
    patch.label = raw.label.trim();
  }

  if (raw.autoExecuteFromFomo !== undefined) {
    if (typeof raw.autoExecuteFromFomo !== 'boolean') {
      return { valid: false, patch, error: 'autoExecuteFromFomo must be a boolean.' };
    }
    patch.autoExecuteFromFomo = raw.autoExecuteFromFomo;
  }

  const boundedNumeric = (
    key: keyof DemoPortfolioPatch,
    min: number,
    max: number,
    integerOnly = false
  ): string | null => {
    const val = raw[key];
    if (val === undefined) return null;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return `${String(key)} must be a finite number.`;
    }
    if (integerOnly && !Number.isInteger(val)) {
      return `${String(key)} must be an integer.`;
    }
    if (val < min || val > max) {
      return `${String(key)} must be between ${min} and ${max}.`;
    }
    (patch as Record<string, unknown>)[key] = val;
    return null;
  };

  const checks = [
    boundedNumeric('maxRiskPerTradePct', 0.1, 100),
    boundedNumeric('maxPositionUsd', 1, 100_000),
    boundedNumeric('maxOpenPositions', 1, 50, true),
    boundedNumeric('maxDailyLossPct', 0.1, 100),
    boundedNumeric('feeBps', 0, 500, true),
    boundedNumeric('slippageBps', 0, 500, true),
    boundedNumeric('defaultSlPct', 0.1, 99),
    boundedNumeric('defaultTpPct', 0.1, 1000),
    boundedNumeric('cooldownSeconds', 0, 86_400, true),
  ];

  const firstError = checks.find(Boolean);
  if (firstError) {
    return { valid: false, patch, error: firstError };
  }

  return { valid: true, patch };
}

function buildPortfolioDbPatch(patch: DemoPortfolioPatch): Record<string, unknown> {
  const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.label !== undefined) dbPatch.label = patch.label;
  if (patch.autoExecuteFromFomo !== undefined) {
    dbPatch.auto_execute_from_fomo = patch.autoExecuteFromFomo;
  }
  if (patch.maxRiskPerTradePct !== undefined) {
    dbPatch.max_risk_per_trade_pct = patch.maxRiskPerTradePct;
  }
  if (patch.maxPositionUsd !== undefined) dbPatch.max_position_usd = patch.maxPositionUsd;
  if (patch.maxOpenPositions !== undefined) dbPatch.max_open_positions = patch.maxOpenPositions;
  if (patch.maxDailyLossPct !== undefined) dbPatch.max_daily_loss_pct = patch.maxDailyLossPct;
  if (patch.feeBps !== undefined) dbPatch.fee_bps = patch.feeBps;
  if (patch.slippageBps !== undefined) dbPatch.slippage_bps = patch.slippageBps;
  if (patch.defaultSlPct !== undefined) dbPatch.default_sl_pct = patch.defaultSlPct;
  if (patch.defaultTpPct !== undefined) dbPatch.default_tp_pct = patch.defaultTpPct;
  if (patch.cooldownSeconds !== undefined) dbPatch.cooldown_seconds = patch.cooldownSeconds;
  return dbPatch;
}

function mapRpcExecutionResult(
  data: Record<string, unknown>,
  isTest: boolean,
  priceSource: string
): DemoExecutionResult {
  const rawStatus = String(data.status ?? 'ERROR');
  const status: DemoExecutionResult['status'] =
    rawStatus === 'FILLED' || rawStatus === 'BLOCKED' ? rawStatus : 'ERROR';

  return {
    attempted: true,
    status,
    duplicate: Boolean(data.duplicate),
    mode: 'DRY_RUN_ONLY',
    executedLiveOrder: false,
    isTest,
    orderId: typeof data.orderId === 'string' ? data.orderId : null,
    positionId: typeof data.positionId === 'string' ? data.positionId : null,
    positionStatus:
      data.positionStatus === 'OPEN' || data.positionStatus === 'CLOSED'
        ? data.positionStatus
        : status === 'FILLED'
          ? 'OPEN'
          : null,
    closeReason:
      data.closeReason === 'SIGNAL_SELL' ||
      data.closeReason === 'STOP_LOSS' ||
      data.closeReason === 'TAKE_PROFIT' ||
      data.closeReason === 'MANUAL_CLOSE'
        ? data.closeReason
        : null,
    symbol: typeof data.symbol === 'string' ? data.symbol : null,
    executedQty: toNullableNum(data.executedQty),
    remainingQty: toNullableNum(data.remainingQty),
    quotedPriceUsd: toNullableNum(data.quotedPriceUsd),
    executedPriceUsd: toNullableNum(data.executedPriceUsd),
    feeUsd: toNullableNum(data.feeUsd),
    realizedPnlUsd: toNullableNum(data.realizedPnlUsd),
    stopLossPrice: toNullableNum(data.stopLossPrice),
    takeProfitPrice: toNullableNum(data.takeProfitPrice),
    availableCashUsd: toNullableNum(data.availableCashUsd),
    reason: typeof data.blockedReason === 'string' ? data.blockedReason : null,
    priceSource,
  };
}

/**
 * Production store backed by External Supabase PostgreSQL with RLS and atomic advisory-locked RPCs.
 */
export function createSupabaseDemoStore(db: SupabaseClient): DemoStoreAdapter {
  return {
    kind: 'supabase',

    async getOrInitPortfolio(ownerId: string, isTest: boolean): Promise<DemoPortfolio> {
      const { data: existing, error: readErr } = await db
        .from('demo_portfolios')
        .select('*')
        .eq('owner_id', ownerId)
        .eq('is_test', isTest)
        .maybeSingle();

      if (readErr) throw readErr;
      if (existing) return mapPortfolioRow(existing as Record<string, unknown>);

      const { error: upsertErr } = await db
        .from('demo_portfolios')
        .upsert(
          {
            owner_id: ownerId,
            label: isTest ? 'TEST Demo Portfolio (Isolated)' : 'Main Demo Portfolio',
            is_test: isTest,
            auto_execute_from_fomo: false,
          },
          { onConflict: 'owner_id,is_test', ignoreDuplicates: true }
        );

      if (upsertErr) throw upsertErr;

      const { data: created, error: refetchErr } = await db
        .from('demo_portfolios')
        .select('*')
        .eq('owner_id', ownerId)
        .eq('is_test', isTest)
        .single();

      if (refetchErr || !created) {
        throw refetchErr ?? new Error('Failed to load demo portfolio.');
      }
      return mapPortfolioRow(created as Record<string, unknown>);
    },

    async updatePortfolioConfig(
      ownerId: string,
      isTest: boolean,
      patch: DemoPortfolioPatch
    ): Promise<DemoPortfolio> {
      await this.getOrInitPortfolio(ownerId, isTest);
      const { data, error } = await db
        .from('demo_portfolios')
        .update(buildPortfolioDbPatch(patch))
        .eq('owner_id', ownerId)
        .eq('is_test', isTest)
        .select('*')
        .single();

      if (error || !data) {
        throw error ?? new Error('Failed to update demo portfolio.');
      }
      return mapPortfolioRow(data as Record<string, unknown>);
    },

    async listPositions(
      ownerId: string,
      isTest: boolean,
      status?: DemoPositionStatus
    ): Promise<DemoPosition[]> {
      let query = db
        .from('demo_positions')
        .select('*')
        .eq('owner_id', ownerId)
        .eq('is_test', isTest)
        .order('opened_at', { ascending: status === 'OPEN' });

      if (status) {
        query = query.eq('status', status);
      }

      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []).map((row) => mapPositionRow(row as Record<string, unknown>));
    },

    async listOrders(ownerId: string, isTest: boolean, limit = 50): Promise<DemoOrder[]> {
      const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
      const { data, error } = await db
        .from('demo_orders')
        .select('*')
        .eq('owner_id', ownerId)
        .eq('is_test', isTest)
        .order('created_at', { ascending: false })
        .limit(safeLimit);

      if (error) throw error;
      return (data ?? []).map((row) => mapOrderRow(row as Record<string, unknown>));
    },

    async getPositionById(
      ownerId: string,
      positionId: string,
      isTest: boolean
    ): Promise<DemoPosition | null> {
      const { data, error } = await db
        .from('demo_positions')
        .select('*')
        .eq('id', positionId)
        .eq('owner_id', ownerId)
        .eq('is_test', isTest)
        .maybeSingle();

      if (error) throw error;
      return data ? mapPositionRow(data as Record<string, unknown>) : null;
    },

    async executeBuyAtomic(input: DemoAtomicBuyInput): Promise<DemoExecutionResult> {
      const { data, error } = await db.rpc('demo_execute_buy_atomic', {
        p_owner_id: input.ownerId,
        p_is_test: input.isTest,
        p_symbol: input.symbol.toUpperCase(),
        p_base_asset: input.baseAsset.toUpperCase(),
        p_network: input.network,
        p_contract_address: input.contractAddress,
        p_requested_usd: input.requestedUsd,
        p_quoted_price_usd: input.quotedPriceUsd,
        p_price_source: input.priceSource,
        p_source_trader: input.sourceTrader,
        p_source_dedup_key: input.sourceDedupKey,
        p_order_idempotency_key: input.orderIdempotencyKey,
        p_raw_log_id: input.rawLogId ?? null,
        p_parsed_log_id: input.parsedLogId ?? null,
      });

      if (error) throw error;
      return mapRpcExecutionResult(
        (data ?? {}) as Record<string, unknown>,
        input.isTest,
        input.priceSource
      );
    },

    async executeSellAtomic(input: DemoAtomicSellInput): Promise<DemoExecutionResult> {
      const { data, error } = await db.rpc('demo_execute_sell_atomic', {
        p_owner_id: input.ownerId,
        p_is_test: input.isTest,
        p_symbol: input.symbol.toUpperCase(),
        p_position_id: input.positionId,
        p_exit_scope: input.exitScope,
        p_exit_percent: input.exitPercent,
        p_exit_qty: input.exitQty,
        p_exit_usd: input.exitUsd,
        p_quoted_price_usd: input.quotedPriceUsd,
        p_price_source: input.priceSource,
        p_close_reason: input.closeReason,
        p_source_dedup_key: input.sourceDedupKey,
        p_order_idempotency_key: input.orderIdempotencyKey,
        p_raw_log_id: input.rawLogId ?? null,
        p_parsed_log_id: input.parsedLogId ?? null,
      });

      if (error) throw error;
      return mapRpcExecutionResult(
        (data ?? {}) as Record<string, unknown>,
        input.isTest,
        input.priceSource
      );
    },

    async updatePositionMarkPrice(
      ownerId: string,
      positionId: string,
      isTest: boolean,
      priceUsd: number,
      unrealizedPnlUsd: number,
      atIso: string
    ): Promise<void> {
      const { error } = await db
        .from('demo_positions')
        .update({
          last_price_usd: priceUsd,
          last_price_at: atIso,
          unrealized_pnl_usd: unrealizedPnlUsd,
          updated_at: atIso,
        })
        .eq('id', positionId)
        .eq('owner_id', ownerId)
        .eq('is_test', isTest)
        .eq('status', 'OPEN');

      if (error) throw error;
    },

    async resetTestPortfolio(ownerId: string): Promise<DemoPortfolio> {
      const portfolio = await this.getOrInitPortfolio(ownerId, true);

      const { error: ordersErr } = await db
        .from('demo_orders')
        .delete()
        .eq('owner_id', ownerId)
        .eq('portfolio_id', portfolio.id)
        .eq('is_test', true);
      if (ordersErr) throw ordersErr;

      const { error: posErr } = await db
        .from('demo_positions')
        .delete()
        .eq('owner_id', ownerId)
        .eq('portfolio_id', portfolio.id)
        .eq('is_test', true);
      if (posErr) throw posErr;

      const { data: updated, error: updErr } = await db
        .from('demo_portfolios')
        .update({
          available_cash_usd: portfolio.startingBalanceUsd,
          daily_realized_pnl_usd: 0,
          daily_pnl_date: new Date().toISOString().slice(0, 10),
          auto_execute_from_fomo: false,
          updated_at: new Date().toISOString(),
        })
        .eq('id', portfolio.id)
        .eq('owner_id', ownerId)
        .eq('is_test', true)
        .select('*')
        .single();

      if (updErr || !updated) {
        throw updErr ?? new Error('Failed to reset TEST demo portfolio.');
      }
      return mapPortfolioRow(updated as Record<string, unknown>);
    },
  };
}

export interface MemoryAtomicStoreOptions {
  /** Optional caller UID simulating auth.uid() for RLS/owner isolation tests. */
  activeCallerOwnerId?: string;
  /** Optional clock override for deterministic cooldown / daily rollover tests. */
  now?: () => Date;
}

/**
 * Isolated transactional in-memory adapter strictly for automated tests.
 * Uses a per-(ownerId, isTest) mutex queue mirroring PostgreSQL pg_advisory_xact_lock + FOR UPDATE,
 * and enforces owner isolation mirroring RLS + demo_assert_owner().
 */
export function createInMemoryAtomicDemoStore(
  options?: MemoryAtomicStoreOptions
): DemoStoreAdapter {
  const portfolios = new Map<string, DemoPortfolio>();
  const positions: DemoPosition[] = [];
  const orders: DemoOrder[] = [];
  const locks = new Map<string, Promise<void>>();
  const getNow = options?.now ?? (() => new Date());

  const assertCallerOwns = (ownerId: string): void => {
    if (options?.activeCallerOwnerId && options.activeCallerOwnerId !== ownerId) {
      throw new Error('Forbidden: owner mismatch for demo trading operation.');
    }
  };

  const withAdvisoryLock = async <T>(lockKey: string, fn: () => Promise<T> | T): Promise<T> => {
    const previous = locks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    locks.set(lockKey, previous.then(() => next));
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(lockKey) === next) {
        locks.delete(lockKey);
      }
    }
  };

  const portfolioKey = (ownerId: string, isTest: boolean): string =>
    `${ownerId}:${isTest ? 'test' : 'main'}`;

  const ensurePortfolioSync = (ownerId: string, isTest: boolean): DemoPortfolio => {
    const key = portfolioKey(ownerId, isTest);
    const existing = portfolios.get(key);
    const today = getNow().toISOString().slice(0, 10);
    if (existing) {
      if (existing.dailyPnlDate !== today) {
        existing.dailyRealizedPnlUsd = 0;
        existing.dailyPnlDate = today;
        existing.updatedAt = getNow().toISOString();
      }
      return existing;
    }

    const nowIso = getNow().toISOString();
    const created: DemoPortfolio = {
      id: crypto.randomUUID(),
      ownerId,
      label: isTest ? 'TEST Demo Portfolio (Isolated)' : 'Main Demo Portfolio',
      isTest,
      autoExecuteFromFomo: false,
      startingBalanceUsd: DEMO_DEFAULT_STARTING_BALANCE_USD,
      availableCashUsd: DEMO_DEFAULT_STARTING_BALANCE_USD,
      dailyRealizedPnlUsd: 0,
      dailyPnlDate: today,
      maxRiskPerTradePct: 2,
      maxPositionUsd: 500,
      maxOpenPositions: 5,
      maxDailyLossPct: 5,
      feeBps: DEMO_DEFAULT_FEE_BPS,
      slippageBps: DEMO_DEFAULT_SLIPPAGE_BPS,
      defaultSlPct: 5,
      defaultTpPct: 10,
      cooldownSeconds: 60,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    portfolios.set(key, created);
    return created;
  };

  return {
    kind: 'memory_atomic',

    async getOrInitPortfolio(ownerId: string, isTest: boolean): Promise<DemoPortfolio> {
      assertCallerOwns(ownerId);
      return withAdvisoryLock(portfolioKey(ownerId, isTest), () => ({
        ...ensurePortfolioSync(ownerId, isTest),
      }));
    },

    async updatePortfolioConfig(
      ownerId: string,
      isTest: boolean,
      patch: DemoPortfolioPatch
    ): Promise<DemoPortfolio> {
      assertCallerOwns(ownerId);
      return withAdvisoryLock(portfolioKey(ownerId, isTest), () => {
        const portfolio = ensurePortfolioSync(ownerId, isTest);
        Object.assign(portfolio, patch, { updatedAt: getNow().toISOString() });
        return { ...portfolio };
      });
    },

    async listPositions(
      ownerId: string,
      isTest: boolean,
      status?: DemoPositionStatus
    ): Promise<DemoPosition[]> {
      assertCallerOwns(ownerId);
      return positions
        .filter((p) => p.ownerId === ownerId && p.isTest === isTest && (!status || p.status === status))
        .sort((a, b) =>
          status === 'OPEN'
            ? a.openedAt.localeCompare(b.openedAt)
            : b.openedAt.localeCompare(a.openedAt)
        )
        .map((p) => ({ ...p }));
    },

    async listOrders(ownerId: string, isTest: boolean, limit = 50): Promise<DemoOrder[]> {
      assertCallerOwns(ownerId);
      return orders
        .filter((o) => o.ownerId === ownerId && o.isTest === isTest)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, Math.min(200, Math.max(1, limit)))
        .map((o) => ({ ...o }));
    },

    async getPositionById(
      ownerId: string,
      positionId: string,
      isTest: boolean
    ): Promise<DemoPosition | null> {
      assertCallerOwns(ownerId);
      const found = positions.find(
        (p) => p.id === positionId && p.ownerId === ownerId && p.isTest === isTest
      );
      return found ? { ...found } : null;
    },

    async executeBuyAtomic(input: DemoAtomicBuyInput): Promise<DemoExecutionResult> {
      assertCallerOwns(input.ownerId);
      const key = portfolioKey(input.ownerId, input.isTest);

      return withAdvisoryLock(key, () => {
        const portfolio = ensurePortfolioSync(input.ownerId, input.isTest);
        const now = getNow();
        const nowIso = now.toISOString();

        const duplicateOrder = orders.find(
          (o) =>
            o.ownerId === input.ownerId &&
            o.orderIdempotencyKey === input.orderIdempotencyKey
        );
        if (duplicateOrder) {
          return {
            attempted: true,
            status: 'BLOCKED',
            duplicate: true,
            mode: 'DRY_RUN_ONLY',
            executedLiveOrder: false,
            isTest: input.isTest,
            orderId: duplicateOrder.id,
            positionId: duplicateOrder.positionId,
            positionStatus: null,
            closeReason: null,
            symbol: duplicateOrder.symbol,
            executedQty: null,
            remainingQty: null,
            quotedPriceUsd: null,
            executedPriceUsd: null,
            feeUsd: null,
            realizedPnlUsd: null,
            stopLossPrice: null,
            takeProfitPrice: null,
            availableCashUsd: portfolio.availableCashUsd,
            reason: 'Duplicate order blocked by order_idempotency_key.',
            priceSource: input.priceSource,
          };
        }

        const risk = evaluateDemoBuyRisk({
          portfolio,
          symbol: input.symbol,
          requestedUsd: input.requestedUsd,
          quotedPriceUsd: input.quotedPriceUsd,
          openPositionsCount: countOpenPositions(positions, portfolio.id),
          lastFilledBuyAtIso: findLastFilledBuyAt(orders, portfolio.id, input.symbol),
          nowMs: now.getTime(),
        });

        if (!risk.allowed) {
          const blockedOrder: DemoOrder = {
            id: crypto.randomUUID(),
            ownerId: input.ownerId,
            portfolioId: portfolio.id,
            positionId: null,
            symbol: input.symbol.toUpperCase(),
            side: 'BUY',
            exitScope: null,
            requestedUsd: input.requestedUsd,
            requestedQty: null,
            executedQty: 0,
            quotedPriceUsd: input.quotedPriceUsd,
            executedPriceUsd: null,
            feeUsd: 0,
            slippageBps: portfolio.slippageBps,
            realizedPnlUsd: 0,
            status: 'BLOCKED',
            blockedReason: risk.blockedReason,
            priceSource: input.priceSource,
            sourceDedupKey: input.sourceDedupKey,
            orderIdempotencyKey: input.orderIdempotencyKey,
            rawLogId: input.rawLogId ?? null,
            parsedLogId: input.parsedLogId ?? null,
            isTest: input.isTest,
            createdAt: nowIso,
          };
          orders.push(blockedOrder);

          return {
            attempted: true,
            status: 'BLOCKED',
            duplicate: false,
            mode: 'DRY_RUN_ONLY',
            executedLiveOrder: false,
            isTest: input.isTest,
            orderId: blockedOrder.id,
            positionId: null,
            positionStatus: null,
            closeReason: null,
            symbol: input.symbol.toUpperCase(),
            executedQty: 0,
            remainingQty: null,
            quotedPriceUsd: input.quotedPriceUsd,
            executedPriceUsd: null,
            feeUsd: 0,
            realizedPnlUsd: 0,
            stopLossPrice: null,
            takeProfitPrice: null,
            availableCashUsd: portfolio.availableCashUsd,
            reason: risk.blockedReason,
            priceSource: input.priceSource,
          };
        }

        const executedPriceUsd = risk.computedExecutedPriceUsd;
        const feeUsd = risk.computedFeeUsd;
        const totalCostUsd = risk.computedTotalCostUsd;
        const qty = round10(input.requestedUsd / executedPriceUsd);
        const { stopLossPrice, takeProfitPrice } = computeSlTpPrices(
          executedPriceUsd,
          portfolio.defaultSlPct,
          portfolio.defaultTpPct
        );

        const pos: DemoPosition = {
          id: crypto.randomUUID(),
          ownerId: input.ownerId,
          portfolioId: portfolio.id,
          symbol: input.symbol.toUpperCase(),
          baseAsset: input.baseAsset.toUpperCase(),
          network: input.network,
          contractAddress: input.contractAddress,
          status: 'OPEN',
          initialQty: qty,
          remainingQty: qty,
          entryPriceUsd: executedPriceUsd,
          entryNotionalUsd: round4(input.requestedUsd),
          entryFeeUsd: feeUsd,
          entrySlippageBps: portfolio.slippageBps,
          stopLossPrice,
          takeProfitPrice,
          lastPriceUsd: input.quotedPriceUsd,
          lastPriceAt: nowIso,
          unrealizedPnlUsd: computeUnrealizedPnlUsd(input.quotedPriceUsd, executedPriceUsd, qty),
          realizedPnlUsd: 0,
          totalFeesUsd: feeUsd,
          closeReason: null,
          sourceTrader: input.sourceTrader,
          sourceDedupKey: input.sourceDedupKey,
          orderIdempotencyKey: input.orderIdempotencyKey,
          isTest: input.isTest,
          openedAt: nowIso,
          closedAt: null,
          updatedAt: nowIso,
        };
        positions.push(pos);

        const order: DemoOrder = {
          id: crypto.randomUUID(),
          ownerId: input.ownerId,
          portfolioId: portfolio.id,
          positionId: pos.id,
          symbol: input.symbol.toUpperCase(),
          side: 'BUY',
          exitScope: null,
          requestedUsd: round4(input.requestedUsd),
          requestedQty: null,
          executedQty: qty,
          quotedPriceUsd: input.quotedPriceUsd,
          executedPriceUsd,
          feeUsd,
          slippageBps: portfolio.slippageBps,
          realizedPnlUsd: 0,
          status: 'FILLED',
          blockedReason: null,
          priceSource: input.priceSource,
          sourceDedupKey: input.sourceDedupKey,
          orderIdempotencyKey: input.orderIdempotencyKey,
          rawLogId: input.rawLogId ?? null,
          parsedLogId: input.parsedLogId ?? null,
          isTest: input.isTest,
          createdAt: nowIso,
        };
        orders.push(order);

        portfolio.availableCashUsd = round4(portfolio.availableCashUsd - totalCostUsd);
        portfolio.updatedAt = nowIso;

        return {
          attempted: true,
          status: 'FILLED',
          duplicate: false,
          mode: 'DRY_RUN_ONLY',
          executedLiveOrder: false,
          isTest: input.isTest,
          orderId: order.id,
          positionId: pos.id,
          positionStatus: 'OPEN',
          closeReason: null,
          symbol: pos.symbol,
          executedQty: qty,
          remainingQty: qty,
          quotedPriceUsd: input.quotedPriceUsd,
          executedPriceUsd,
          feeUsd,
          realizedPnlUsd: 0,
          stopLossPrice,
          takeProfitPrice,
          availableCashUsd: portfolio.availableCashUsd,
          reason: null,
          priceSource: input.priceSource,
        };
      });
    },

    async executeSellAtomic(input: DemoAtomicSellInput): Promise<DemoExecutionResult> {
      assertCallerOwns(input.ownerId);
      const key = portfolioKey(input.ownerId, input.isTest);

      return withAdvisoryLock(key, () => {
        const portfolio = ensurePortfolioSync(input.ownerId, input.isTest);
        const nowIso = getNow().toISOString();

        const duplicateOrder = orders.find(
          (o) =>
            o.ownerId === input.ownerId &&
            o.orderIdempotencyKey === input.orderIdempotencyKey
        );
        if (duplicateOrder) {
          return {
            attempted: true,
            status: 'BLOCKED',
            duplicate: true,
            mode: 'DRY_RUN_ONLY',
            executedLiveOrder: false,
            isTest: input.isTest,
            orderId: duplicateOrder.id,
            positionId: duplicateOrder.positionId,
            positionStatus: null,
            closeReason: null,
            symbol: duplicateOrder.symbol,
            executedQty: null,
            remainingQty: null,
            quotedPriceUsd: null,
            executedPriceUsd: null,
            feeUsd: null,
            realizedPnlUsd: null,
            stopLossPrice: null,
            takeProfitPrice: null,
            availableCashUsd: portfolio.availableCashUsd,
            reason: 'Duplicate sell order blocked by order_idempotency_key.',
            priceSource: input.priceSource,
          };
        }

        const pos = input.positionId
          ? positions.find(
              (p) =>
                p.id === input.positionId &&
                p.ownerId === input.ownerId &&
                p.portfolioId === portfolio.id &&
                p.status === 'OPEN'
            )
          : positions
              .filter(
                (p) =>
                  p.ownerId === input.ownerId &&
                  p.portfolioId === portfolio.id &&
                  p.symbol === input.symbol.toUpperCase() &&
                  p.status === 'OPEN'
              )
              .sort((a, b) => a.openedAt.localeCompare(b.openedAt))[0];

        let blockedReason: string | null = null;
        let executedPriceUsd = 0;
        let targetQty = 0;

        if (!pos) {
          blockedReason = `NO_OPEN_POSITION: no open demo position for ${input.symbol.toUpperCase()}.`;
        } else if (!Number.isFinite(input.quotedPriceUsd) || input.quotedPriceUsd <= 0) {
          blockedReason = 'PRICE_UNAVAILABLE: invalid or missing market price.';
        } else {
          executedPriceUsd = computeSellExecutedPrice(input.quotedPriceUsd, portfolio.slippageBps);
          if (input.exitScope === 'FULL') {
            targetQty = pos.remainingQty;
          } else if (
            input.exitScope === 'PARTIAL_PERCENT' &&
            input.exitPercent !== null &&
            input.exitPercent > 0 &&
            input.exitPercent <= 100
          ) {
            targetQty = round10(pos.remainingQty * (input.exitPercent / 100));
          } else if (
            input.exitScope === 'PARTIAL_QTY' &&
            input.exitQty !== null &&
            input.exitQty > 0
          ) {
            targetQty = round10(input.exitQty);
          } else if (
            input.exitScope === 'PARTIAL_USD' &&
            input.exitUsd !== null &&
            input.exitUsd > 0
          ) {
            targetQty = round10(input.exitUsd / executedPriceUsd);
          } else {
            blockedReason = `INVALID_EXIT_SCOPE: ${input.exitScope}`;
          }

          if (!blockedReason && targetQty > pos.remainingQty) {
            blockedReason = `INSUFFICIENT_POSITION_QTY: requested ${targetQty} exceeds remaining_qty ${pos.remainingQty}.`;
          }
        }

        if (blockedReason || !pos) {
          const blockedOrder: DemoOrder = {
            id: crypto.randomUUID(),
            ownerId: input.ownerId,
            portfolioId: portfolio.id,
            positionId: pos?.id ?? null,
            symbol: input.symbol.toUpperCase(),
            side: 'SELL',
            exitScope: input.exitScope,
            requestedUsd: input.exitUsd,
            requestedQty: input.exitQty,
            executedQty: 0,
            quotedPriceUsd: input.quotedPriceUsd,
            executedPriceUsd: null,
            feeUsd: 0,
            slippageBps: portfolio.slippageBps,
            realizedPnlUsd: 0,
            status: 'BLOCKED',
            blockedReason,
            priceSource: input.priceSource,
            sourceDedupKey: input.sourceDedupKey,
            orderIdempotencyKey: input.orderIdempotencyKey,
            rawLogId: input.rawLogId ?? null,
            parsedLogId: input.parsedLogId ?? null,
            isTest: input.isTest,
            createdAt: nowIso,
          };
          orders.push(blockedOrder);
          return {
            attempted: true,
            status: 'BLOCKED',
            duplicate: false,
            mode: 'DRY_RUN_ONLY',
            executedLiveOrder: false,
            isTest: input.isTest,
            orderId: blockedOrder.id,
            positionId: pos?.id ?? null,
            positionStatus: pos?.status ?? null,
            closeReason: null,
            symbol: input.symbol.toUpperCase(),
            executedQty: 0,
            remainingQty: pos?.remainingQty ?? null,
            quotedPriceUsd: input.quotedPriceUsd,
            executedPriceUsd: null,
            feeUsd: 0,
            realizedPnlUsd: 0,
            stopLossPrice: null,
            takeProfitPrice: null,
            availableCashUsd: portfolio.availableCashUsd,
            reason: blockedReason,
            priceSource: input.priceSource,
          };
        }

        const grossProceeds = round4(targetQty * executedPriceUsd);
        const feeUsd = computeFeeUsd(grossProceeds, portfolio.feeBps);
        const netProceeds = round4(grossProceeds - feeUsd);
        const ratio = targetQty / pos.initialQty;
        const costBasis = round4(pos.entryNotionalUsd * ratio);
        const entryFeeShare = round4(pos.entryFeeUsd * ratio);
        const realizedPnlUsd = round4(netProceeds - costBasis - entryFeeShare);

        let newRemaining = Math.max(0, round10(pos.remainingQty - targetQty));
        const newStatus: DemoPositionStatus = newRemaining <= 1e-10 ? 'CLOSED' : 'OPEN';
        if (newStatus === 'CLOSED') {
          newRemaining = 0;
        }

        pos.remainingQty = newRemaining;
        pos.status = newStatus;
        pos.lastPriceUsd = input.quotedPriceUsd;
        pos.lastPriceAt = nowIso;
        pos.unrealizedPnlUsd =
          newStatus === 'CLOSED'
            ? 0
            : computeUnrealizedPnlUsd(input.quotedPriceUsd, pos.entryPriceUsd, newRemaining);
        pos.realizedPnlUsd = round4(pos.realizedPnlUsd + realizedPnlUsd);
        pos.totalFeesUsd = round4(pos.totalFeesUsd + feeUsd);
        if (newStatus === 'CLOSED') {
          pos.closeReason = input.closeReason;
          pos.closedAt = nowIso;
        }
        pos.updatedAt = nowIso;

        const order: DemoOrder = {
          id: crypto.randomUUID(),
          ownerId: input.ownerId,
          portfolioId: portfolio.id,
          positionId: pos.id,
          symbol: input.symbol.toUpperCase(),
          side: 'SELL',
          exitScope: input.exitScope,
          requestedUsd: input.exitUsd,
          requestedQty: input.exitQty,
          executedQty: targetQty,
          quotedPriceUsd: input.quotedPriceUsd,
          executedPriceUsd,
          feeUsd,
          slippageBps: portfolio.slippageBps,
          realizedPnlUsd,
          status: 'FILLED',
          blockedReason: null,
          priceSource: input.priceSource,
          sourceDedupKey: input.sourceDedupKey,
          orderIdempotencyKey: input.orderIdempotencyKey,
          rawLogId: input.rawLogId ?? null,
          parsedLogId: input.parsedLogId ?? null,
          isTest: input.isTest,
          createdAt: nowIso,
        };
        orders.push(order);

        portfolio.availableCashUsd = round4(portfolio.availableCashUsd + netProceeds);
        portfolio.dailyRealizedPnlUsd = round4(portfolio.dailyRealizedPnlUsd + realizedPnlUsd);
        portfolio.updatedAt = nowIso;

        return {
          attempted: true,
          status: 'FILLED',
          duplicate: false,
          mode: 'DRY_RUN_ONLY',
          executedLiveOrder: false,
          isTest: input.isTest,
          orderId: order.id,
          positionId: pos.id,
          positionStatus: newStatus,
          closeReason: newStatus === 'CLOSED' ? input.closeReason : null,
          symbol: pos.symbol,
          executedQty: targetQty,
          remainingQty: newRemaining,
          quotedPriceUsd: input.quotedPriceUsd,
          executedPriceUsd,
          feeUsd,
          realizedPnlUsd,
          stopLossPrice: pos.stopLossPrice,
          takeProfitPrice: pos.takeProfitPrice,
          availableCashUsd: portfolio.availableCashUsd,
          reason: null,
          priceSource: input.priceSource,
        };
      });
    },

    async updatePositionMarkPrice(
      ownerId: string,
      positionId: string,
      isTest: boolean,
      priceUsd: number,
      unrealizedPnlUsd: number,
      atIso: string
    ): Promise<void> {
      assertCallerOwns(ownerId);
      const pos = positions.find(
        (p) =>
          p.id === positionId &&
          p.ownerId === ownerId &&
          p.isTest === isTest &&
          p.status === 'OPEN'
      );
      if (pos) {
        pos.lastPriceUsd = priceUsd;
        pos.lastPriceAt = atIso;
        pos.unrealizedPnlUsd = unrealizedPnlUsd;
        pos.updatedAt = atIso;
      }
    },

    async resetTestPortfolio(ownerId: string): Promise<DemoPortfolio> {
      assertCallerOwns(ownerId);
      return withAdvisoryLock(portfolioKey(ownerId, true), () => {
        const portfolio = ensurePortfolioSync(ownerId, true);
        for (let i = orders.length - 1; i >= 0; i -= 1) {
          if (orders[i].ownerId === ownerId && orders[i].portfolioId === portfolio.id && orders[i].isTest) {
            orders.splice(i, 1);
          }
        }
        for (let i = positions.length - 1; i >= 0; i -= 1) {
          if (positions[i].ownerId === ownerId && positions[i].portfolioId === portfolio.id && positions[i].isTest) {
            positions.splice(i, 1);
          }
        }
        portfolio.availableCashUsd = portfolio.startingBalanceUsd;
        portfolio.dailyRealizedPnlUsd = 0;
        portfolio.dailyPnlDate = getNow().toISOString().slice(0, 10);
        portfolio.autoExecuteFromFomo = false;
        portfolio.updatedAt = getNow().toISOString();
        return { ...portfolio };
      });
    },
  };
}

function makeSkippedResult(isTest: boolean, reason: string, symbol: string | null = null): DemoExecutionResult {
  return {
    attempted: false,
    status: 'SKIPPED',
    duplicate: false,
    mode: 'DRY_RUN_ONLY',
    executedLiveOrder: false,
    isTest,
    orderId: null,
    positionId: null,
    positionStatus: null,
    closeReason: null,
    symbol,
    executedQty: null,
    remainingQty: null,
    quotedPriceUsd: null,
    executedPriceUsd: null,
    feeUsd: null,
    realizedPnlUsd: null,
    stopLossPrice: null,
    takeProfitPrice: null,
    availableCashUsd: null,
    reason,
    priceSource: null,
  };
}

/**
 * Evaluates a validated FOMO signal against the DRY_RUN_ONLY demo engine.
 * - Real signals (`isTest=false`) NEVER execute unless `portfolio.autoExecuteFromFomo === true`.
 * - Test signals (`isTest=true`) are routed strictly to the isolated `is_test=true` portfolio.
 */
export async function executeFomoSignalInDemo(
  input: DemoExecuteFomoSignalInput
): Promise<DemoExecutionResult> {
  const {
    store,
    ownerId,
    parsed,
    spotGuard,
    rawLogId = null,
    parsedLogId = null,
    forceTestPortfolio = false,
    allowTestExecution = false,
  } = input;
  const priceFetcher: DemoPriceFetcher = input.priceFetcher ?? fetchBinancePublicSpotPrice;
  const isTestPortfolio = forceTestPortfolio || parsed.isTest;

  if (!spotGuard.allowedForFutureExecution || !spotGuard.candidateOrder) {
    return makeSkippedResult(
      isTestPortfolio,
      spotGuard.blockedReasons[0] ?? 'Signal not eligible for demo execution.',
      parsed.tokenSymbol
    );
  }

  const portfolio = await store.getOrInitPortfolio(ownerId, isTestPortfolio);
  const canExecuteTest = isTestPortfolio && (allowTestExecution || portfolio.autoExecuteFromFomo);
  const canExecuteReal = !isTestPortfolio && portfolio.autoExecuteFromFomo;

  if (!canExecuteTest && !canExecuteReal) {
    return makeSkippedResult(
      isTestPortfolio,
      'AUTO_EXECUTE_DISABLED: auto_execute_from_fomo is false for this portfolio.',
      spotGuard.candidateOrder.symbol
    );
  }

  const normalized = normalizeBinanceUsdtSymbol(spotGuard.candidateOrder.symbol);
  if (!normalized) {
    return makeSkippedResult(
      isTestPortfolio,
      `INVALID_SYMBOL: ${spotGuard.candidateOrder.symbol}`,
      spotGuard.candidateOrder.symbol
    );
  }

  const quote = await priceFetcher(normalized.pair);
  if (!quote || !Number.isFinite(quote.priceUsd) || quote.priceUsd <= 0) {
    return makeSkippedResult(
      isTestPortfolio,
      `PRICE_UNAVAILABLE: Binance Public API returned no valid quote for ${normalized.pair}.`,
      normalized.pair
    );
  }

  if (spotGuard.candidateOrder.side === 'BUY') {
    const requestedUsd =
      spotGuard.candidateOrder.quoteOrderQtyUsd && spotGuard.candidateOrder.quoteOrderQtyUsd > 0
        ? spotGuard.candidateOrder.quoteOrderQtyUsd
        : portfolio.maxPositionUsd;

    return store.executeBuyAtomic({
      ownerId,
      isTest: isTestPortfolio,
      symbol: normalized.pair,
      baseAsset: normalized.baseAsset,
      network: spotGuard.candidateOrder.network,
      contractAddress: spotGuard.candidateOrder.contractAddress,
      requestedUsd,
      quotedPriceUsd: quote.priceUsd,
      priceSource: quote.source,
      sourceTrader: spotGuard.candidateOrder.sourceTrader,
      sourceDedupKey: spotGuard.candidateOrder.sourceDedupKey,
      orderIdempotencyKey: spotGuard.orderIdempotencyKey,
      rawLogId,
      parsedLogId,
    });
  }

  // SELL flow: supports FULL, PARTIAL_PERCENT, PARTIAL_QTY, PARTIAL_USD
  const exitScope: FomoExitScope = spotGuard.candidateOrder.exitScope ?? 'FULL';
  const exitPercent = spotGuard.candidateOrder.exitPercent ?? null;
  const exitQty = spotGuard.candidateOrder.resolvedSellQty ?? null;
  const exitUsd =
    exitScope === 'PARTIAL_USD' ? spotGuard.candidateOrder.quoteOrderQtyUsd ?? null : null;

  return store.executeSellAtomic({
    ownerId,
    isTest: isTestPortfolio,
    symbol: normalized.pair,
    positionId: null,
    exitScope: exitScope === 'UNKNOWN' ? 'FULL' : exitScope,
    exitPercent,
    exitQty,
    exitUsd,
    quotedPriceUsd: quote.priceUsd,
    priceSource: quote.source,
    closeReason: 'SIGNAL_SELL',
    sourceDedupKey: spotGuard.candidateOrder.sourceDedupKey,
    orderIdempotencyKey: spotGuard.orderIdempotencyKey,
    rawLogId,
    parsedLogId,
  });
}

/**
 * Evaluates mark prices, unrealized PnL, Stop Loss, and Take Profit for OPEN demo positions.
 * NOTE: Runs only while the server executes ticks/webhooks or receives /api/demo/tick calls;
 * NOT guaranteed 24/7 when Cloud Run scales to zero.
 */
export async function evaluateOpenPositionsTick(
  store: DemoStoreAdapter,
  ownerId: string,
  isTest: boolean,
  priceFetcher: DemoPriceFetcher = fetchBinancePublicSpotPrice
): Promise<DemoTickResult> {
  try {
    const openPositions = await store.listPositions(ownerId, isTest, 'OPEN');
    const results: DemoTickItemResult[] = [];
    let updatedPositions = 0;
    let closedBySl = 0;
    let closedByTp = 0;
    let unavailablePrices = 0;

    // Fetch each unique symbol once per tick
    const uniqueSymbols = Array.from(new Set(openPositions.map((p) => p.symbol)));
    const quoteMap = new Map<string, Awaited<ReturnType<DemoPriceFetcher>>>();
    for (const symbol of uniqueSymbols) {
      const q = await priceFetcher(symbol);
      quoteMap.set(symbol, q);
    }

    const nowIso = new Date().toISOString();
    const bucket = Math.floor(Date.now() / 60_000);

    for (const pos of openPositions) {
      const quote = quoteMap.get(pos.symbol) ?? null;
      if (!quote || !Number.isFinite(quote.priceUsd) || quote.priceUsd <= 0) {
        unavailablePrices += 1;
        results.push({
          positionId: pos.id,
          symbol: pos.symbol,
          priceUsd: null,
          priceSource: null,
          action: 'PRICE_UNAVAILABLE',
          unrealizedPnlUsd: pos.unrealizedPnlUsd,
          realizedPnlUsd: null,
          detail: 'No valid Binance Public API price returned.',
        });
        continue;
      }

      const hitSl = pos.stopLossPrice !== null && quote.priceUsd <= pos.stopLossPrice;
      const hitTp = pos.takeProfitPrice !== null && quote.priceUsd >= pos.takeProfitPrice;

      if (hitSl || hitTp) {
        const closeReason: DemoCloseReason = hitSl ? 'STOP_LOSS' : 'TAKE_PROFIT';
        const prefix = hitSl ? 'sl' : 'tp';
        const idempotencyKey = `${prefix}:${pos.id}:${bucket}`;

        const sellRes = await store.executeSellAtomic({
          ownerId,
          isTest,
          symbol: pos.symbol,
          positionId: pos.id,
          exitScope: 'FULL',
          exitPercent: null,
          exitQty: null,
          exitUsd: null,
          quotedPriceUsd: quote.priceUsd,
          priceSource: quote.source,
          closeReason,
          sourceDedupKey: `${prefix}:${pos.id}`,
          orderIdempotencyKey: idempotencyKey,
        });

        if (sellRes.status === 'FILLED') {
          if (hitSl) closedBySl += 1;
          else closedByTp += 1;
          results.push({
            positionId: pos.id,
            symbol: pos.symbol,
            priceUsd: quote.priceUsd,
            priceSource: quote.source,
            action: hitSl ? 'STOP_LOSS_CLOSED' : 'TAKE_PROFIT_CLOSED',
            unrealizedPnlUsd: 0,
            realizedPnlUsd: sellRes.realizedPnlUsd,
            detail: `${closeReason} triggered at $${quote.priceUsd}`,
          });
        } else {
          results.push({
            positionId: pos.id,
            symbol: pos.symbol,
            priceUsd: quote.priceUsd,
            priceSource: quote.source,
            action: 'ERROR',
            unrealizedPnlUsd: pos.unrealizedPnlUsd,
            realizedPnlUsd: null,
            detail: sellRes.reason ?? 'Auto-close blocked.',
          });
        }
        continue;
      }

      const unrealizedPnl = computeUnrealizedPnlUsd(
        quote.priceUsd,
        pos.entryPriceUsd,
        pos.remainingQty
      );
      await store.updatePositionMarkPrice(
        ownerId,
        pos.id,
        isTest,
        quote.priceUsd,
        unrealizedPnl,
        nowIso
      );
      updatedPositions += 1;
      results.push({
        positionId: pos.id,
        symbol: pos.symbol,
        priceUsd: quote.priceUsd,
        priceSource: quote.source,
        action: 'UPDATED',
        unrealizedPnlUsd: unrealizedPnl,
        realizedPnlUsd: null,
        detail: null,
      });
    }

    return {
      ok: true,
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
      isTest,
      checkedPositions: openPositions.length,
      updatedPositions,
      closedBySl,
      closedByTp,
      unavailablePrices,
      results,
      note: DEMO_MONITORING_CAVEAT,
    };
  } catch (err) {
    if (isDemoSchemaMissingError(err)) {
      return {
        ok: false,
        mode: 'DRY_RUN_ONLY',
        executedLiveOrder: false,
        isTest,
        checkedPositions: 0,
        updatedPositions: 0,
        closedBySl: 0,
        closedByTp: 0,
        unavailablePrices: 0,
        results: [],
        note: 'Demo schema not applied yet in Supabase. Run supabase/migrations/demo_trading_engine.sql first.',
        schemaMissing: true,
      };
    }
    throw err;
  }
}

export async function closePositionManually(
  store: DemoStoreAdapter,
  ownerId: string,
  positionId: string,
  isTest: boolean,
  options?: {
    exitScope?: 'FULL' | 'PARTIAL_PERCENT' | 'PARTIAL_QTY' | 'PARTIAL_USD';
    exitPercent?: number | null;
    exitQty?: number | null;
    exitUsd?: number | null;
    priceFetcher?: DemoPriceFetcher;
  }
): Promise<DemoExecutionResult> {
  const pos = await store.getPositionById(ownerId, positionId, isTest);
  if (!pos || pos.status !== 'OPEN') {
    return makeSkippedResult(isTest, 'OPEN_POSITION_NOT_FOUND');
  }

  const priceFetcher = options?.priceFetcher ?? fetchBinancePublicSpotPrice;
  const quote = await priceFetcher(pos.symbol);
  if (!quote || !Number.isFinite(quote.priceUsd) || quote.priceUsd <= 0) {
    return makeSkippedResult(
      isTest,
      `PRICE_UNAVAILABLE: Binance Public API returned no valid quote for ${pos.symbol}.`,
      pos.symbol
    );
  }

  const idempotencyKey = `manual:${pos.id}:${crypto.randomUUID()}`;
  return store.executeSellAtomic({
    ownerId,
    isTest,
    symbol: pos.symbol,
    positionId: pos.id,
    exitScope: options?.exitScope ?? 'FULL',
    exitPercent: options?.exitPercent ?? null,
    exitQty: options?.exitQty ?? null,
    exitUsd: options?.exitUsd ?? null,
    quotedPriceUsd: quote.priceUsd,
    priceSource: quote.source,
    closeReason: 'MANUAL_CLOSE',
    sourceDedupKey: `manual:${pos.id}`,
    orderIdempotencyKey: idempotencyKey,
  });
}

export async function buildDemoSummary(
  store: DemoStoreAdapter,
  ownerId: string,
  isTest: boolean
): Promise<DemoSummary> {
  const [portfolio, allPositions, recentOrders] = await Promise.all([
    store.getOrInitPortfolio(ownerId, isTest),
    store.listPositions(ownerId, isTest),
    store.listOrders(ownerId, isTest, 50),
  ]);

  let openPositionsCount = 0;
  let closedPositionsCount = 0;
  let openMarketValueUsd = 0;
  let totalUnrealizedPnlUsd = 0;
  let totalRealizedPnlUsd = 0;
  let totalFeesUsd = 0;
  let winningTradesCount = 0;
  let losingTradesCount = 0;

  for (const pos of allPositions) {
    totalRealizedPnlUsd += pos.realizedPnlUsd;
    totalFeesUsd += pos.totalFeesUsd;

    if (pos.status === 'OPEN') {
      openPositionsCount += 1;
      const mark = pos.lastPriceUsd ?? pos.entryPriceUsd;
      openMarketValueUsd += mark * pos.remainingQty;
      totalUnrealizedPnlUsd += pos.unrealizedPnlUsd;
    } else {
      closedPositionsCount += 1;
      if (pos.realizedPnlUsd > 0) winningTradesCount += 1;
      else if (pos.realizedPnlUsd < 0) losingTradesCount += 1;
    }
  }

  const totalEquityUsd = round4(portfolio.availableCashUsd + openMarketValueUsd);
  const totalReturnPct =
    portfolio.startingBalanceUsd > 0
      ? round4(((totalEquityUsd - portfolio.startingBalanceUsd) / portfolio.startingBalanceUsd) * 100)
      : 0;
  const decidedTrades = winningTradesCount + losingTradesCount;
  const winRatePct =
    decidedTrades > 0 ? round4((winningTradesCount / decidedTrades) * 100) : null;

  return {
    mode: 'DRY_RUN_ONLY',
    executedLiveOrder: false,
    isTest,
    monitoringCaveat: DEMO_MONITORING_CAVEAT,
    portfolio,
    openPositionsCount,
    closedPositionsCount,
    openMarketValueUsd: round4(openMarketValueUsd),
    totalEquityUsd,
    totalUnrealizedPnlUsd: round4(totalUnrealizedPnlUsd),
    totalRealizedPnlUsd: round4(totalRealizedPnlUsd),
    totalFeesUsd: round4(totalFeesUsd),
    totalReturnPct,
    winRatePct,
    winningTradesCount,
    losingTradesCount,
    recentOrdersCount: recentOrders.length,
  };
}
