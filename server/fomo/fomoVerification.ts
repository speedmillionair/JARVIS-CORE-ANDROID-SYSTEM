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
  const fixedTs = '2026-12-19T02:30:00.000Z';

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
      eventTimestampIso: fixedTs,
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
      t1.spotGuard.executedLiveOrder === false,
    classification: t1.parsed.classification,
    eligibleForSpotCopy: t1.parsed.eligibleForSpotCopy,
    duplicate: t1.duplicate,
    executedLiveOrder: t1.spotGuard.executedLiveOrder,
    executionLogIds: [t1.rawLogId, t1.parsedLogId, ...(t1.dedupLogId ? [t1.dedupLogId] : [])],
    detail: `Parsed BUY ${t1.parsed.tokenSymbol} $${t1.parsed.tradeValueUsd} (${t1.parsed.network}) · Spot Guard DRY_RUN_ONLY`,
  });

  // TEST 2: Sell signal -> VALID_SPOT_SELL (dry-run only)
  const t2 = await ingestFomoSignalEvent(
    db,
    ownerId,
    {
      source: 'test_synthetic',
      externalEventId: `test-sell-${testRunId}`,
      rawText: '@test_verified_trader sold $1,200 of $WIF on Solana spot',
      traderHandle: '@test_verified_trader',
      side: 'sell',
      tokenSymbol: 'WIF',
      contractAddress: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
      network: 'solana',
      tradeValueUsd: 1200,
      eventTimestampIso: fixedTs,
      marketType: 'SPOT',
      isTest: true,
      testRunId,
    },
    { watchlistOverride: testOnlyVerifiedList }
  );
  tests.push({
    id: 2,
    name: 'Test 2: Sell Signal (VALID_SPOT_SELL)',
    passed:
      t2.parsed.classification === 'VALID_SPOT_SELL' &&
      t2.parsed.eligibleForSpotCopy === true &&
      t2.spotGuard.allowedForFutureExecution === true &&
      t2.spotGuard.executedLiveOrder === false,
    classification: t2.parsed.classification,
    eligibleForSpotCopy: t2.parsed.eligibleForSpotCopy,
    duplicate: t2.duplicate,
    executedLiveOrder: t2.spotGuard.executedLiveOrder,
    executionLogIds: [t2.rawLogId, t2.parsedLogId, ...(t2.dedupLogId ? [t2.dedupLogId] : [])],
    detail: `Parsed SELL ${t2.parsed.tokenSymbol} $${t2.parsed.tradeValueUsd} (${t2.parsed.network}) · Spot Guard DRY_RUN_ONLY`,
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
      eventTimestampIso: fixedTs,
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
      eventTimestampIso: fixedTs,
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
      t4.spotGuard.allowedForFutureExecution === false,
    classification: t4.parsed.classification,
    eligibleForSpotCopy: t4.parsed.eligibleForSpotCopy,
    duplicate: t4.duplicate,
    executedLiveOrder: t4.spotGuard.executedLiveOrder,
    executionLogIds: [t4.rawLogId, t4.parsedLogId, ...(t4.dedupLogId ? [t4.dedupLogId] : [])],
    detail: `Matched existing dedup key ${t4.parsed.dedupKey}`,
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
      eventTimestampIso: fixedTs,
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
