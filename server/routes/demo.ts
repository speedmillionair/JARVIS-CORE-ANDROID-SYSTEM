import { Router } from 'express';
import {
  createServiceClient,
  requireOwnerAuth,
  type AuthenticatedRequest,
} from '../supabase.ts';
import {
  fetchBinancePublicSpotPrice,
  normalizeBinanceUsdtSymbol,
} from '../demo/cryptoPriceFeed.ts';
import {
  buildDemoSummary,
  closePositionManually,
  createSupabaseDemoStore,
  DEMO_MONITORING_CAVEAT,
  evaluateOpenPositionsTick,
  isDemoSchemaMissingError,
  validateDemoPortfolioPatch,
} from '../demo/demoTradingEngine.ts';
import type { DemoPositionStatus } from '../demo/types.ts';

export const demoRouter = Router();

// Strict owner authentication + single-owner lock on every route
demoRouter.use(requireOwnerAuth);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseIsTestParam(val: unknown): boolean {
  if (val === true || val === 'true' || val === '1') return true;
  return false;
}

function getWriteStore(res: import('express').Response) {
  const serviceClient = createServiceClient();
  if (!serviceClient) {
    res.status(503).json({
      error: 'SUPABASE_SERVICE_ROLE_KEY is required for Demo Trading Engine writes.',
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
    });
    return null;
  }
  return createSupabaseDemoStore(serviceClient);
}

function handleDemoRouteError(res: import('express').Response, err: unknown): void {
  if (isDemoSchemaMissingError(err)) {
    res.status(503).json({
      error: 'Demo Trading Engine tables are not initialized in Supabase yet.',
      migrationFile: 'supabase/migrations/demo_trading_engine.sql',
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
    });
    return;
  }
  const message = err instanceof Error ? err.message : 'Demo Trading Engine error.';
  res.status(500).json({
    error: message,
    mode: 'DRY_RUN_ONLY',
    executedLiveOrder: false,
  });
}

/** GET /api/demo/summary?isTest=true|false */
demoRouter.get('/summary', async (req: AuthenticatedRequest, res) => {
  try {
    const store = getWriteStore(res);
    if (!store) return;
    const ownerId = req.user!.id;
    const isTest = parseIsTestParam(req.query.isTest);
    const summary = await buildDemoSummary(store, ownerId, isTest);
    res.json(summary);
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});

/** PUT /api/demo/portfolio */
demoRouter.put('/portfolio', async (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    const record = body as Record<string, unknown>;
    const isTest = parseIsTestParam(record.isTest);
    const validation = validateDemoPortfolioPatch(record);
    if (!validation.valid) {
      res.status(400).json({ error: validation.error ?? 'Invalid portfolio settings.' });
      return;
    }

    const store = getWriteStore(res);
    if (!store) return;
    const portfolio = await store.updatePortfolioConfig(
      req.user!.id,
      isTest,
      validation.patch
    );
    res.json({
      ok: true,
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
      monitoringCaveat: DEMO_MONITORING_CAVEAT,
      portfolio,
    });
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});

/** GET /api/demo/positions?isTest=true|false&status=OPEN|CLOSED (strict RLS SELECT-only via req.db) */
demoRouter.get('/positions', async (req: AuthenticatedRequest, res) => {
  try {
    const isTest = parseIsTestParam(req.query.isTest);
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
    const status: DemoPositionStatus | undefined =
      rawStatus === 'OPEN' || rawStatus === 'CLOSED' ? rawStatus : undefined;

    const store = createSupabaseDemoStore(req.db!);
    const positions = await store.listPositions(req.user!.id, isTest, status);
    res.json({
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
      isTest,
      count: positions.length,
      positions,
    });
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});

/** GET /api/demo/orders?isTest=true|false&limit=50 (strict RLS SELECT-only via req.db) */
demoRouter.get('/orders', async (req: AuthenticatedRequest, res) => {
  try {
    const isTest = parseIsTestParam(req.query.isTest);
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;

    const store = createSupabaseDemoStore(req.db!);
    const orders = await store.listOrders(req.user!.id, isTest, limit);
    res.json({
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
      isTest,
      count: orders.length,
      orders,
    });
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});

/** POST /api/demo/positions/:id/close */
demoRouter.post('/positions/:id/close', async (req: AuthenticatedRequest, res) => {
  try {
    const positionId = String(req.params.id ?? '');
    if (!UUID_REGEX.test(positionId)) {
      res.status(400).json({ error: 'Invalid position id.' });
      return;
    }

    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const isTest = parseIsTestParam(body.isTest);
    const rawScope = typeof body.exitScope === 'string' ? body.exitScope.toUpperCase() : 'FULL';
    const exitScope =
      rawScope === 'PARTIAL_PERCENT' ||
      rawScope === 'PARTIAL_QTY' ||
      rawScope === 'PARTIAL_USD' ||
      rawScope === 'FULL'
        ? rawScope
        : 'FULL';

    const exitPercent =
      body.exitPercent !== undefined && Number.isFinite(Number(body.exitPercent))
        ? Number(body.exitPercent)
        : null;
    const exitQty =
      body.exitQty !== undefined && Number.isFinite(Number(body.exitQty))
        ? Number(body.exitQty)
        : null;
    const exitUsd =
      body.exitUsd !== undefined && Number.isFinite(Number(body.exitUsd))
        ? Number(body.exitUsd)
        : null;

    if (exitScope === 'PARTIAL_PERCENT' && (exitPercent === null || exitPercent <= 0 || exitPercent > 100)) {
      res.status(400).json({ error: 'exitPercent must be between 0 and 100.' });
      return;
    }
    if (exitScope === 'PARTIAL_QTY' && (exitQty === null || exitQty <= 0)) {
      res.status(400).json({ error: 'exitQty must be a positive number.' });
      return;
    }
    if (exitScope === 'PARTIAL_USD' && (exitUsd === null || exitUsd <= 0)) {
      res.status(400).json({ error: 'exitUsd must be a positive number.' });
      return;
    }

    const store = getWriteStore(res);
    if (!store) return;
    const result = await closePositionManually(store, req.user!.id, positionId, isTest, {
      exitScope,
      exitPercent,
      exitQty,
      exitUsd,
    });
    res.status(result.status === 'FILLED' ? 200 : 409).json(result);
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});

/** POST /api/demo/tick */
demoRouter.post('/tick', async (req: AuthenticatedRequest, res) => {
  try {
    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const isTest = parseIsTestParam(body.isTest);

    const store = getWriteStore(res);
    if (!store) return;
    const tick = await evaluateOpenPositionsTick(store, req.user!.id, isTest);
    res.status(tick.schemaMissing ? 503 : 200).json(tick);
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});

/** GET /api/demo/price/:symbol (read-only Binance Spot Public API proxy) */
demoRouter.get('/price/:symbol', async (req: AuthenticatedRequest, res) => {
  try {
    const rawSymbol = String(req.params.symbol ?? '');
    const normalized = normalizeBinanceUsdtSymbol(rawSymbol);
    if (!normalized) {
      res.status(400).json({ error: 'Invalid Binance Spot symbol.' });
      return;
    }
    const quote = await fetchBinancePublicSpotPrice(normalized.pair);
    if (!quote) {
      res.status(404).json({
        error: `No Binance Spot USDT price available for ${normalized.pair}.`,
        mode: 'DRY_RUN_ONLY',
        executedLiveOrder: false,
      });
      return;
    }
    res.json({
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
      quote,
    });
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});

/** POST /api/demo/test/reset — strictly resets ONLY the isolated is_test=true portfolio */
demoRouter.post('/test/reset', async (req: AuthenticatedRequest, res) => {
  try {
    const store = getWriteStore(res);
    if (!store) return;
    const portfolio = await store.resetTestPortfolio(req.user!.id);
    res.json({
      ok: true,
      mode: 'DRY_RUN_ONLY',
      executedLiveOrder: false,
      isTest: true,
      portfolio,
    });
  } catch (err) {
    handleDemoRouteError(res, err);
  }
});
