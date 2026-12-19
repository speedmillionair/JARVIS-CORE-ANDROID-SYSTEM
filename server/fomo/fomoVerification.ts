import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getFomoConnectorStatus,
  getOrInitFomoWatchlist,
  ingestFomoSignalEvent,
  probeFomoApiHealth,
  recordConnectorHealthEvent,
} from './fomoConnector.ts';
import type { FomoTraderWatchItem } from './types.ts';

export interface FomoTestCaseResult {
  id: number;
  name: string;
  passed: boolean;
  classification?: string;
  eligibleForSpotCopy?: boolean;
  duplicate?: boolean;
  executedLiveOrder?: boolean;
  executionLogIds: string[];
  detail: string;
}

export async function runFomoPhase2AcceptanceTests(
  db: SupabaseClient,
  ownerId: string
): Promise<{
  ok: boolean;
  testRunId: string;
  summaryLogId: string;
  passedCount: number;
  totalCount: number;
  watchlistLogId: string;
  watchlist: FomoTraderWatchItem[];
  connectorStatus: ReturnType<typeof getFomoConnectorStatus>;
  tests: FomoTestCaseResult[];
}> {
  const testRunId = crypto.randomUUID().slice(0, 8);
  const { watchlist, logId: watchlistLogId } = await getOrInitFomoWatchlist(db, ownerId);
  const connectorStatus = getFomoConnectorStatus(watchlist);

  // In-memory synthetic verified trader used ONLY for parser tests 1-4.
  // Production watchlist (@pointfarmcap, Unipcs) remains strictly UNVERIFIED in Supabase.
  const testOnlyVerifiedList: FomoTraderWatchItem[] = [
    ...watchlist,
    {
      handle: 'test_verified_trader',
      displayName: 'Test Verified Trader (SYNTHETIC)',
      aliases: ['@test_verified_trader'],
      verificationStatus: 'VERIFIED',
      wallets: {
        solana: null,
        evm: null,
      },
      walletProofSource: 'synthetic_test_only',
      verificationNote: 'Used exclusively in Phase 2 acceptance test suite; not a real trader.',
      enabled: true,
      addedAt: new Date().toISOString(),
    },
  ];

  const tests: FomoTestCaseResult[] = [];
  const nowMs = Date.now();
  const freshTs = new Date(nowMs).toISOString();

  // TEST 1: Buy signal -> VALID_SPOT_BUY (dry-run only)
  const buyEventId = `test-buy-${testRunId}`;
  const t1 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: buyEventId,
      rawText: '@test_verified_trader bought $2,500 of $BONK on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'buy',
      tokenSymbol: 'BONK',
      contractAddress: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      network: 'solana',
      tradeValueUsd: 2500,
      eventTimestampIso: freshTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 1,
    name: 'Test 1: Buy Signal (VALID_SPOT_BUY)',
    passed:
      t1.parsed.classification === 'VALID_SPOT_BUY' &&
      t1.parsed.eligibleForSpotCopy === true &&
      t1.spotGuard.allowedForFutureExecution === true &&
      t1.spotGuard.mode === 'DRY_RUN_ONLY' &&
      t1.spotGuard.executedLiveOrder === false &&
      t1.spotGuard.orderIdempotencyKey.startsWith('jrv_'),
    classification: t1.parsed.classification,
    eligibleForSpotCopy: t1.parsed.eligibleForSpotCopy,
    duplicate: t1.duplicate,
    executedLiveOrder: t1.spotGuard.executedLiveOrder,
    executionLogIds: [t1.rawLogId, t1.parsedLogId, ...(t1.dedupLogId ? [t1.dedupLogId] : [])],
    detail: `Parsed BUY ${t1.parsed.tokenSymbol} $${t1.parsed.tradeValueUsd} (${t1.parsed.network}) · key=${t1.spotGuard.orderIdempotencyKey} · Spot Guard DRY_RUN_ONLY`,
  });

  // TEST 2: Explicit partial Sell signal with verified balance -> VALID_SPOT_SELL (dry-run only)
  const t2 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-sell-${testRunId}`,
      rawText: '@test_verified_trader sold 25% of $WIF on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'sell',
      tokenSymbol: 'WIF',
      contractAddress: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
      network: 'solana',
      tradeValueUsd: 1200,
      exitScope: 'PARTIAL_PERCENT',
      exitPercent: 25,
      availableBalanceQty: 1000,
      eventTimestampIso: freshTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 2,
    name: 'Test 2: Partial Sell Signal with Balance (VALID_SPOT_SELL)',
    passed:
      t2.parsed.classification === 'VALID_SPOT_SELL' &&
      t2.parsed.exitScope === 'PARTIAL_PERCENT' &&
      t2.parsed.eligibleForSpotCopy === true &&
      t2.spotGuard.allowedForFutureExecution === true &&
      t2.spotGuard.candidateOrder?.resolvedSellQty === 250 &&
      t2.spotGuard.mode === 'DRY_RUN_ONLY' &&
      t2.spotGuard.executedLiveOrder === false,
    classification: t2.parsed.classification,
    eligibleForSpotCopy: t2.parsed.eligibleForSpotCopy,
    duplicate: t2.duplicate,
    executedLiveOrder: t2.spotGuard.executedLiveOrder,
    executionLogIds: [t2.rawLogId, t2.parsedLogId, ...(t2.dedupLogId ? [t2.dedupLogId] : [])],
    detail: `Parsed SELL ${t2.parsed.tokenSymbol} ${t2.parsed.exitPercent}% -> resolvedSellQty=${t2.spotGuard.candidateOrder?.resolvedSellQty} (${t2.parsed.network}) · DRY_RUN_ONLY`,
  });

  // TEST 3: Perp signal excluded -> PERP
  const t3 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-perp-${testRunId}`,
      rawText: '@test_verified_trader opened 10x LONG perp on SOL on Hyperliquid ($5,000)',
      traderHandle: '@test_verified_trader',
      side: 'buy',
      tokenSymbol: 'SOL',
      network: 'hyperliquid',
      tradeValueUsd: 5000,
      eventTimestampIso: freshTs,
      marketType: 'PERP',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 3,
    name: 'Test 3: Perp Signal Excluded (PERP)',
    passed:
      t3.parsed.classification === 'PERP' &&
      t3.parsed.eligibleForSpotCopy === false &&
      t3.spotGuard.allowedForFutureExecution === false,
    classification: t3.parsed.classification,
    eligibleForSpotCopy: t3.parsed.eligibleForSpotCopy,
    duplicate: t3.duplicate,
    executedLiveOrder: t3.spotGuard.executedLiveOrder,
    executionLogIds: [t3.rawLogId, t3.parsedLogId, ...(t3.dedupLogId ? [t3.dedupLogId] : [])],
    detail: `Blocked by Spot-only policy: ${t3.spotGuard.blockedReasons[0] ?? 'PERP excluded'}`,
  });

  // TEST 4: Duplicate notification blocked -> DUPLICATE (replays exact externalEventId from Test 1)
  const t4 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: buyEventId,
      rawText: '@test_verified_trader bought $2,500 of $BONK on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'buy',
      tokenSymbol: 'BONK',
      contractAddress: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      network: 'solana',
      tradeValueUsd: 2500,
      eventTimestampIso: freshTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 4,
    name: 'Test 4: Duplicate Signal Blocked (DUPLICATE)',
    passed:
      t4.duplicate === true &&
      t4.parsed.classification === 'DUPLICATE' &&
      t4.parsed.eligibleForSpotCopy === false &&
      t4.spotGuard.allowedForFutureExecution === false &&
      t4.spotGuard.executedLiveOrder === false &&
      t4.spotGuard.orderIdempotencyKey === t1.spotGuard.orderIdempotencyKey &&
      t4.spotGuard.blockedReasons.length > 0,
    classification: t4.parsed.classification,
    eligibleForSpotCopy: t4.parsed.eligibleForSpotCopy,
    duplicate: t4.duplicate,
    executedLiveOrder: t4.spotGuard.executedLiveOrder,
    executionLogIds: [t4.rawLogId, t4.parsedLogId, ...(t4.dedupLogId ? [t4.dedupLogId] : [])],
    detail: `Matched existing dedup key ${t4.parsed.dedupKey} & idempotency key ${t4.spotGuard.orderIdempotencyKey}`,
  });

  // TEST 5: Unverified real watchlist trader (@pointfarmcap) excluded -> UNVERIFIED
  const t5 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-unverified-${testRunId}`,
      rawText: '@pointfarmcap bought $3,000 of $STONK on Solana spot',
      traderHandle: '@pointfarmcap',
      side: 'buy',
      tokenSymbol: 'STONK',
      network: 'solana',
      tradeValueUsd: 3000,
      eventTimestampIso: freshTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: watchlist }
  );
  tests.push({
    id: 5,
    name: 'Test 5: Unverified Trader Excluded (UNVERIFIED)',
    passed:
      t5.parsed.classification === 'UNVERIFIED' &&
      t5.parsed.matchedWatchHandle === 'pointfarmcap' &&
      t5.parsed.traderVerified === false &&
      t5.parsed.eligibleForSpotCopy === false &&
      t5.spotGuard.allowedForFutureExecution === false,
    classification: t5.parsed.classification,
    eligibleForSpotCopy: t5.parsed.eligibleForSpotCopy,
    duplicate: t5.duplicate,
    executedLiveOrder: t5.spotGuard.executedLiveOrder,
    executionLogIds: [t5.rawLogId, t5.parsedLogId, ...(t5.dedupLogId ? [t5.dedupLogId] : [])],
    detail: `Watchlist trader @pointfarmcap blocked because wallet verificationStatus=UNVERIFIED`,
  });

  // TEST 6: Data source outage & recovery recorded in execution_logs
  const outageLogId = await recordConnectorHealthEvent(db, ownerId, {
    state: 'outage',
    channel: 'fomoapi_io',
    detail: 'Simulated upstream HTTP 503 outage during acceptance test',
    httpStatus: 503,
    isTest: true,
    testRunId,
  });
  const liveHealthProbe = await probeFomoApiHealth();
  const recoveryState = liveHealthProbe.ok ? 'recovered' : 'outage';
  const recoveryLogId = await recordConnectorHealthEvent(db, ownerId, {
    state: recoveryState,
    channel: 'fomoapi_io',
    detail: liveHealthProbe.detail,
    httpStatus: liveHealthProbe.httpStatus,
    isTest: true,
    testRunId,
  });
  tests.push({
    id: 6,
    name: 'Test 6: Data Source Outage & Recovery',
    passed: Boolean(outageLogId && recoveryLogId && liveHealthProbe.ok),
    executionLogIds: [outageLogId, recoveryLogId],
    detail: `Recorded simulated HTTP 503 outage -> real HTTPS recovery probe (${liveHealthProbe.detail})`,
  });

  // TEST 7: Server-side continuity without phone connected
  const serverContinuityLogId = await recordConnectorHealthEvent(db, ownerId, {
    state: 'healthy',
    channel: 'server_webhook_and_persistence',
    detail:
      `Server executed all ingestion/dedup/health tests independently of any phone or browser session. ` +
      `Live FOMO feed connected: ${connectorStatus.liveFeedConnected}. ` +
      `Webhook secret configured: ${connectorStatus.webhookSecretConfigured}. ` +
      `FOMO API key configured: ${connectorStatus.fomoApiKeyConfigured}.`,
    httpStatus: liveHealthProbe.httpStatus,
    isTest: true,
    testRunId,
  });
  tests.push({
    id: 7,
    name: 'Test 7: Server Continuity Without Phone',
    passed:
      connectorStatus.phoneRequiredForServerIngestion === false &&
      Boolean(watchlistLogId && serverContinuityLogId),
    executionLogIds: [watchlistLogId, serverContinuityLogId],
    detail:
      `Server-side persistence & connector operational without phone (liveFeedConnected=${connectorStatus.liveFeedConnected}, awaiting FOMO_API_KEY or Android listener for real signals)`,
  });

  // TEST 8: STALE trade (>90s) and STALE notification lag (>60s without tradeEventTime)
  const staleTradeTs = new Date(nowMs - 120_000).toISOString();
  const staleNotifTs = new Date(nowMs - 75_000).toISOString();
  const t8a = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-stale-trade-${testRunId}`,
      rawText: '@test_verified_trader bought $1,000 of $BONK on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'buy',
      tokenSymbol: 'BONK',
      network: 'solana',
      tradeValueUsd: 1000,
      tradeEventTimeIso: staleTradeTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  const t8b = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'android_notification',
      externalEventId: `test-stale-notif-${testRunId}`,
      rawText: '@test_verified_trader bought $1,000 of $BONK on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'buy',
      tokenSymbol: 'BONK',
      network: 'solana',
      tradeValueUsd: 1000,
      notificationPostTimeIso: staleNotifTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 8,
    name: 'Test 8: Stale Trade & Notification Lag Blocked (STALE)',
    passed:
      t8a.parsed.classification === 'STALE' &&
      t8a.parsed.timeAssessment === 'STALE' &&
      t8a.parsed.eligibleForSpotCopy === false &&
      t8a.spotGuard.allowedForFutureExecution === false &&
      t8a.spotGuard.executedLiveOrder === false &&
      t8b.parsed.classification === 'STALE' &&
      t8b.parsed.timeAssessment === 'STALE' &&
      t8b.parsed.tradeEventTimeIso === null &&
      t8b.spotGuard.allowedForFutureExecution === false &&
      t8b.spotGuard.executedLiveOrder === false,
    classification: t8a.parsed.classification,
    eligibleForSpotCopy: false,
    duplicate: t8a.duplicate || t8b.duplicate,
    executedLiveOrder: false,
    executionLogIds: [t8a.rawLogId, t8a.parsedLogId, t8b.rawLogId, t8b.parsedLogId],
    detail: `Blocked tradeAge=120s (${t8a.parsed.timeAssessment}) & notifLag=75s (${t8b.parsed.timeAssessment}, tradeEventTimeIso=null)`,
  });

  // TEST 9: Future timestamp beyond skew threshold -> CLOCK_SKEW_UNVERIFIED
  const futureTs = new Date(nowMs + 45_000).toISOString();
  const t9 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-skew-${testRunId}`,
      rawText: '@test_verified_trader bought $1,000 of $BONK on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'buy',
      tokenSymbol: 'BONK',
      network: 'solana',
      tradeValueUsd: 1000,
      tradeEventTimeIso: futureTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 9,
    name: 'Test 9: Clock Skew Blocked (CLOCK_SKEW_UNVERIFIED)',
    passed:
      t9.parsed.classification === 'CLOCK_SKEW_UNVERIFIED' &&
      t9.parsed.timeAssessment === 'CLOCK_SKEW_UNVERIFIED' &&
      t9.parsed.eligibleForSpotCopy === false &&
      t9.spotGuard.allowedForFutureExecution === false &&
      t9.spotGuard.executedLiveOrder === false,
    classification: t9.parsed.classification,
    eligibleForSpotCopy: t9.parsed.eligibleForSpotCopy,
    duplicate: t9.duplicate,
    executedLiveOrder: t9.spotGuard.executedLiveOrder,
    executionLogIds: [t9.rawLogId, t9.parsedLogId],
    detail: `Blocked future timestamp +45s (${t9.parsed.timeAssessment})`,
  });

  // TEST 10: Incomplete SELL (missing exitScope/qty/percent/USD) -> UNKNOWN
  const t10 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-sell-incomplete-${testRunId}`,
      rawText: '@test_verified_trader sold $WIF on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'sell',
      tokenSymbol: 'WIF',
      network: 'solana',
      eventTimestampIso: freshTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 10,
    name: 'Test 10: Incomplete Sell Blocked (UNKNOWN)',
    passed:
      t10.parsed.exitScope === 'UNKNOWN' &&
      t10.parsed.classification === 'UNKNOWN' &&
      t10.parsed.eligibleForSpotCopy === false &&
      t10.spotGuard.allowedForFutureExecution === false &&
      t10.spotGuard.candidateOrder === null &&
      t10.spotGuard.executedLiveOrder === false,
    classification: t10.parsed.classification,
    eligibleForSpotCopy: t10.parsed.eligibleForSpotCopy,
    duplicate: t10.duplicate,
    executedLiveOrder: t10.spotGuard.executedLiveOrder,
    executionLogIds: [t10.rawLogId, t10.parsedLogId],
    detail: `Blocked incomplete SELL (exitScope=${t10.parsed.exitScope}) without assuming 100% close`,
  });

  // TEST 11: Oversized SELL (exitQty > availableBalanceQty) -> blocked by Spot Guard
  const t11 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-sell-oversized-${testRunId}`,
      rawText: '@test_verified_trader sold 500 $WIF on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'sell',
      tokenSymbol: 'WIF',
      network: 'solana',
      exitScope: 'PARTIAL_QTY',
      exitQty: 500,
      availableBalanceQty: 200,
      eventTimestampIso: freshTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 11,
    name: 'Test 11: Oversized Sell Blocked (Balance Check)',
    passed:
      t11.spotGuard.allowedForFutureExecution === false &&
      t11.spotGuard.candidateOrder === null &&
      t11.spotGuard.executedLiveOrder === false &&
      t11.spotGuard.blockedReasons.some((r) => r.toLowerCase().includes('exceeds available balance')),
    classification: t11.parsed.classification,
    eligibleForSpotCopy: t11.parsed.eligibleForSpotCopy,
    duplicate: t11.duplicate,
    executedLiveOrder: t11.spotGuard.executedLiveOrder,
    executionLogIds: [t11.rawLogId, t11.parsedLogId],
    detail: `Blocked PARTIAL_QTY SELL 500 > availableBalanceQty 200 (${t11.spotGuard.blockedReasons[0] ?? 'balance guard'})`,
  });

  // TEST 12: Android Bridge notificationPostTimeIso never populates tradeEventTimeIso
  const t12 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'android_notification',
      externalEventId: `test-android-posttime-${testRunId}`,
      rawText: '@test_verified_trader bought $500 of $BONK on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'buy',
      tokenSymbol: 'BONK',
      network: 'solana',
      tradeValueUsd: 500,
      notificationPostTimeIso: freshTs,
      eventTimestampIso: freshTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 12,
    name: 'Test 12: Android postTime Separated from Trade Time',
    passed:
      t12.parsed.tradeEventTimeIso === null &&
      t12.parsed.notificationPostTimeIso === freshTs &&
      t12.spotGuard.mode === 'DRY_RUN_ONLY' &&
      t12.spotGuard.executedLiveOrder === false,
    classification: t12.parsed.classification,
    eligibleForSpotCopy: t12.parsed.eligibleForSpotCopy,
    duplicate: t12.duplicate,
    executedLiveOrder: t12.spotGuard.executedLiveOrder,
    executionLogIds: [t12.rawLogId, t12.parsedLogId],
    detail: `Android notificationPostTimeIso preserved (${t12.parsed.notificationPostTimeIso}) while tradeEventTimeIso remained null`,
  });

  const passedCount = tests.filter((t) => t.passed).length;
  const totalCount = tests.length;
  const allPassed = passedCount === totalCount;

  const { data: summaryRow, error: summaryErr } = await db
    .from('execution_logs')
    .insert({
      owner_id: ownerId,
      tool_name: 'fomo_test_run',
      action_summary: `[TEST] FOMO Phase 2 Acceptance Suite (${testRunId}): ${passedCount}/${totalCount} PASSED`,
      status: allPassed ? 'success' : 'failed',
      input_payload: {
        test_run_id: testRunId,
        is_test: true,
        suite: 'fomo_phase2_acceptance',
      },
      output_payload: {
        passedCount,
        totalCount,
        liveFeedConnected: connectorStatus.liveFeedConnected,
        tests,
      },
    })
    .select('id')
    .single();

  if (summaryErr || !summaryRow?.id) {
    throw new Error(summaryErr?.message ?? 'Failed to save FOMO acceptance test summary.');
  }

  return {
    ok: allPassed,
    testRunId,
    summaryLogId: String(summaryRow.id),
    passedCount,
    totalCount,
    watchlistLogId,
    watchlist,
    connectorStatus,
    tests,
  };
}
