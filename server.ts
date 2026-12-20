import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  createAnonClient,
  createServiceClient,
  getSupabaseConfigStatus,
  requireOwnerAuth,
  verifyCsrfOrigin,
} from './server/supabase.ts';
import { authRouter } from './server/routes/auth.ts';
import { workspaceRouter } from './server/routes/workspace.ts';
import { agentRouter } from './server/routes/agent.ts';
import { telephonyRouter } from './server/routes/telephony.ts';
import { telegramRouter } from './server/routes/telegram.ts';
import { cronRouter } from './server/routes/cron.ts';
import { fomoRouter } from './server/routes/fomo.ts';
import { demoRouter } from './server/routes/demo.ts';
import {
  getFomoConnectorStatus,
  getOrInitFomoWatchlist,
} from './server/fomo/fomoConnector.ts';
import { runFomoPhase2AcceptanceTests } from './server/fomo/fomoVerification.ts';
import {
  createSupabaseDemoStore,
  isDemoSchemaMissingError,
} from './server/demo/demoTradingEngine.ts';
import { runDemoEngineVerificationSuite } from './server/demo/demoVerification.ts';
import { isTelegramWebhookSecretConfigured } from './server/integrations/telegram.ts';
import {
  fetchTwelveDataXauBundle,
  getEdgeFunctionUrl,
  isTwelveDataConfigured,
} from './server/integrations/secretsManager.ts';
import { analyzeGoldTimeframeCandles } from './server/monitors/goldMonitor.ts';
import { isCronSecretConfigured } from './server/scheduler/jobRunner.ts';
import {
  getDailyTokenAlertLimit,
  getSwiftActionUrl,
  mintBackgroundOwnerJwt,
  runSwiftActionAgent,
  testSwiftActionConnection,
} from './server/agent/swiftActionEngine.ts';
import { executeGetGoldMarketData } from './server/tools/goldMarketTool.ts';
import {
  buildGoldMonitoringStatusReport,
  getDaemonRuntimeState,
  runBackgroundSchedulerTick,
  startBackgroundAutomationDaemon,
} from './server/scheduler/backgroundDaemon.ts';
import { runEndToEndGoldVerification } from './server/monitors/goldVerification.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.set('trust proxy', 1);
  app.use(cookieParser());
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        const pathname = ((req as express.Request).originalUrl ?? req.url ?? '').split('?')[0];
        if (
          pathname === '/api/telephony/sip/inbound' ||
          pathname === '/api/telephony/sip/outbound' ||
          pathname === '/api/telephony/sip/events'
        ) {
          (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
        }
      },
    })
  );

  // Health & readiness diagnostics (exposes boolean flags, status codes, and env var names only, never secret values)
  app.get('/api/health', async (_req, res) => {
    const sb = getSupabaseConfigStatus();
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
    const swiftActionConfigured = Boolean(getSwiftActionUrl());
    const missingEnvVars = [...sb.missingEnvVars];

    let supabaseReachable = false;
    let schemaReady = false;
    let supabaseCheckStatus:
      | 'ready'
      | 'not_configured'
      | 'connection_error'
      | 'invalid_key'
      | 'missing_schema'
      | 'unknown_error' = 'not_configured';
    let supabaseCheckReason: string | null = null;

    if (sb.configured) {
      try {
        const anon = createAnonClient();
        const { error, status } = await anon.from('system_owner_lock').select('id').limit(1);

        if (!error) {
          supabaseReachable = true;
          schemaReady = true;
          supabaseCheckStatus = 'ready';
        } else {
          const msg = (error.message ?? '').toLowerCase();
          const code = (error.code ?? '').toUpperCase();

          if (
            msg.includes('fetch failed') ||
            msg.includes('enotfound') ||
            msg.includes('econnrefused') ||
            msg.includes('etimedout') ||
            msg.includes('network') ||
            status === 0 ||
            status >= 502
          ) {
            supabaseReachable = false;
            schemaReady = false;
            supabaseCheckStatus = 'connection_error';
            supabaseCheckReason = 'Unable to reach Supabase host.';
          } else if (
            status === 401 ||
            status === 403 ||
            code === 'PGRST301' ||
            code === 'PGRST302' ||
            msg.includes('invalid api key') ||
            msg.includes('no api key') ||
            msg.includes('jwt')
          ) {
            supabaseReachable = true;
            schemaReady = false;
            supabaseCheckStatus = 'invalid_key';
            supabaseCheckReason = 'Supabase rejected the configured API key.';
          } else if (
            code === '42P01' ||
            code === 'PGRST205' ||
            msg.includes('does not exist') ||
            msg.includes('schema cache')
          ) {
            supabaseReachable = true;
            schemaReady = false;
            supabaseCheckStatus = 'missing_schema';
            supabaseCheckReason = 'Required database tables were not found in Supabase.';
          } else {
            supabaseReachable = true;
            schemaReady = false;
            supabaseCheckStatus = 'unknown_error';
            supabaseCheckReason = code ? `Database check returned code ${code}.` : 'Database check returned an error.';
          }
        }
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message.toLowerCase() : '';
        supabaseReachable = false;
        schemaReady = false;
        supabaseCheckStatus = 'connection_error';
        supabaseCheckReason = rawMsg.includes('invalid supabaseurl')
          ? 'Invalid SUPABASE_URL format.'
          : 'Failed to connect to Supabase.';
      }
    }

    res.json({
      supabaseConfigured: sb.configured,
      supabaseReachable,
      supabaseCheckStatus,
      supabaseCheckReason,
      serviceRoleConfigured: sb.serviceRoleConfigured,
      geminiConfigured,
      swiftActionConfigured,
      twelveDataConfigured: isTwelveDataConfigured(),
      sipWebhookConfigured: Boolean(process.env.SIP_WEBHOOK_SECRET?.trim()),
      telegramTokenConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
      telegramChatIdConfigured: Boolean(process.env.TELEGRAM_CHAT_ID?.trim()),
      telegramWebhookSecretConfigured: isTelegramWebhookSecretConfigured(),
      cronWebhookConfigured: isCronSecretConfigured(),
      dailyTokenAlertLimit: getDailyTokenAlertLimit(),
      ownerEmailRestricted: Boolean(process.env.JARVIS_OWNER_EMAIL?.trim()),
      schemaReady,
      missingEnvVars,
    });
  });

  // Loopback-only swift-action live verification (single non-retried test using owner Supabase Auth JWT)
  app.get('/api/internal/swift-action-verify', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const serviceClient = createServiceClient();
    if (!serviceClient) {
      res.status(503).json({
        connected: false,
        endpointUrl: getSwiftActionUrl(),
        error: 'SUPABASE_SERVICE_ROLE_KEY is required for loopback owner JWT verification.',
      });
      return;
    }

    const bgSession = await mintBackgroundOwnerJwt(serviceClient);
    if (!bgSession) {
      res.status(409).json({
        connected: false,
        endpointUrl: getSwiftActionUrl(),
        error: 'Owner account not initialized in system_owner_lock or magiclink generation failed.',
      });
      return;
    }

    const testResult = await testSwiftActionConnection(bgSession.jwt, undefined, 'ar');
    res.status(testResult.connected ? 200 : 502).json(testResult);
  });

  // Loopback-only Edge Function verification (no secrets returned)
  app.get('/api/internal/edge-verify', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const resolvedEdgeUrl = getEdgeFunctionUrl();
    const sbUrl = process.env.SUPABASE_URL?.trim() ?? '';
    const sbMatchesTarget = sbUrl.includes('jxglwfrjpgnwsknnpdbf');

    try {
      const bundle = await fetchTwelveDataXauBundle(30);
      const marginConfig = { mode: 'points' as const, value: 0, lookbackCandles: 20 };
      const h1 = analyzeGoldTimeframeCandles({
        timeframe: 'H1',
        interval: '1h',
        candles: bundle.h1Candles,
        marginConfig,
      });
      const h4 = analyzeGoldTimeframeCandles({
        timeframe: 'H4',
        interval: '4h',
        candles: bundle.h4Candles,
        marginConfig,
      });

      res.json({
        connected: true,
        resolvedEdgeUrl,
        sbMatchesTarget,
        livePrice: bundle.livePrice,
        checkedAt: bundle.checkedAt,
        h1Count: bundle.h1Candles.length,
        h4Count: bundle.h4Candles.length,
        h1Analysis: h1.analysis,
        h4Analysis: h4.analysis,
      });
    } catch (err) {
      res.status(502).json({
        connected: false,
        resolvedEdgeUrl,
        sbMatchesTarget,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Loopback-only get_gold_market_data tool & AI loop verification
  app.get('/api/internal/gold-tool-verify', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const withModel = req.query.withModel === '1';
    const toolResult = await executeGetGoldMarketData({
      lookbackCandles: 20,
      candleLimit: 5,
    });

    if (!withModel) {
      res.status(toolResult.ok ? 200 : toolResult.httpStatus || 502).json({
        toolResult,
      });
      return;
    }

    const serviceClient = createServiceClient();
    if (!serviceClient) {
      res.status(503).json({
        toolResult,
        modelLoopError: 'SUPABASE_SERVICE_ROLE_KEY missing for loopback model verification.',
      });
      return;
    }

    const bgSession = await mintBackgroundOwnerJwt(serviceClient);
    if (!bgSession) {
      res.status(409).json({
        toolResult,
        modelLoopError: 'Owner session minting failed for loopback verification.',
      });
      return;
    }

    try {
      const agentRes = await runSwiftActionAgent({
        db: serviceClient,
        ownerId: bgSession.ownerId,
        userJwt: bgSession.jwt,
        conversationId: '',
        userMessage: 'حلل حركة الذهب XAU/USD على فريمي H1 و H4 بناءً على البيانات الحية الحالية فقط باختصار.',
        task: 'chat',
        uiLanguage: 'ar',
      });
      res.json({
        toolResult,
        agentLoop: {
          ok: true,
          model: agentRes.usage.model,
          totalTokens: agentRes.usage.totalTokens,
          toolEvents: agentRes.toolEvents,
          replyText: agentRes.replyText,
        },
      });
    } catch (err) {
      res.status(502).json({
        toolResult,
        agentLoop: {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
  });

  // Loopback-only read-only Telegram Bot API verification (no message sent, no webhook modified, no secrets returned)
  app.get('/api/internal/telegram-verify', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
    const chatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? '';
    const webhookSecretConfigured = isTelegramWebhookSecretConfigured();

    const result: {
      tokenConfigured: boolean;
      chatIdConfigured: boolean;
      webhookSecretConfigured: boolean;
      botValid: boolean;
      botUsername: string | null;
      chatValid: boolean;
      chatType: string | null;
      chatTitle: string | null;
      webhookInfo: {
        url: string;
        hasCustomCertificate: boolean;
        pendingUpdateCount: number;
        lastErrorDate: number | null;
        lastErrorMessage: string | null;
        maxConnections: number | null;
        allowedUpdates: string[];
      } | null;
      error: string | null;
    } = {
      tokenConfigured: Boolean(token),
      chatIdConfigured: Boolean(chatId),
      webhookSecretConfigured,
      botValid: false,
      botUsername: null,
      chatValid: false,
      chatType: null,
      chatTitle: null,
      webhookInfo: null,
      error: null,
    };

    if (!token) {
      res.json(result);
      return;
    }

    try {
      const meRes = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`);
      const meJson = (await meRes.json()) as {
        ok?: boolean;
        result?: { username?: string };
        description?: string;
      };
      if (!meRes.ok || !meJson.ok) {
        result.error = meJson.description ?? `Telegram getMe failed (${meRes.status})`;
        res.json(result);
        return;
      }
      result.botValid = true;
      result.botUsername = meJson.result?.username ? `@${meJson.result.username}` : null;

      if (chatId) {
        const chatRes = await fetch(
          `https://api.telegram.org/bot${encodeURIComponent(token)}/getChat?chat_id=${encodeURIComponent(chatId)}`
        );
        const chatJson = (await chatRes.json()) as {
          ok?: boolean;
          result?: { type?: string; title?: string; username?: string };
          description?: string;
        };
        if (chatRes.ok && chatJson.ok) {
          result.chatValid = true;
          result.chatType = chatJson.result?.type ?? null;
          result.chatTitle =
            chatJson.result?.title ??
            (chatJson.result?.username ? `@${chatJson.result.username}` : null);
        }
      }

      const whRes = await fetch(
        `https://api.telegram.org/bot${encodeURIComponent(token)}/getWebhookInfo`
      );
      const whJson = (await whRes.json()) as {
        ok?: boolean;
        result?: {
          url?: string;
          has_custom_certificate?: boolean;
          pending_update_count?: number;
          last_error_date?: number;
          last_error_message?: string;
          max_connections?: number;
          allowed_updates?: string[];
        };
        description?: string;
      };
      if (!whRes.ok || !whJson.ok) {
        result.error = whJson.description ?? `Telegram getWebhookInfo failed (${whRes.status})`;
        res.json(result);
        return;
      }
      result.webhookInfo = {
        url: whJson.result?.url ?? '',
        hasCustomCertificate: Boolean(whJson.result?.has_custom_certificate),
        pendingUpdateCount: whJson.result?.pending_update_count ?? 0,
        lastErrorDate: whJson.result?.last_error_date ?? null,
        lastErrorMessage: whJson.result?.last_error_message ?? null,
        maxConnections: whJson.result?.max_connections ?? null,
        allowedUpdates: Array.isArray(whJson.result?.allowed_updates)
          ? whJson.result.allowed_updates
          : [],
      };

      res.json(result);
    } catch {
      result.error = 'Unable to reach Telegram Bot API (network error).';
      res.json(result);
    }
  });

  // Loopback-only Telegram setWebhook helper (executes ONLY when explicitly invoked after owner approval)
  app.post('/api/internal/telegram-set-webhook', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? '';
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';

    if (!token || !secret) {
      res.status(503).json({
        error: 'TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET must be configured.',
      });
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      res.status(400).json({ error: 'Valid HTTPS webhook URL is required.' });
      return;
    }
    if (parsedUrl.protocol !== 'https:') {
      res.status(400).json({ error: 'Webhook URL must use HTTPS.' });
      return;
    }

    try {
      const setRes = await fetch(
        `https://api.telegram.org/bot${encodeURIComponent(token)}/setWebhook`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: parsedUrl.toString(),
            secret_token: secret,
            allowed_updates: ['message', 'edited_message'],
          }),
        }
      );
      const setJson = (await setRes.json()) as {
        ok?: boolean;
        result?: boolean;
        description?: string;
      };
      if (!setRes.ok || !setJson.ok) {
        res.status(502).json({
          ok: false,
          error: setJson.description ?? `Telegram setWebhook failed (${setRes.status})`,
        });
        return;
      }
      res.json({
        ok: true,
        url: parsedUrl.toString(),
        secretTokenApplied: true,
        description: setJson.description ?? 'Webhook was set',
      });
    } catch {
      res.status(502).json({
        ok: false,
        error: 'Unable to reach Telegram Bot API (network error).',
      });
    }
  });

  // Loopback-only 24/7 gold monitoring status report (zero secrets returned)
  app.get('/api/internal/gold-status', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const serviceClient = createServiceClient();
    if (!serviceClient) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY not available.' });
      return;
    }

    const { data: lockRow } = await serviceClient
      .from('system_owner_lock')
      .select('owner_user_id')
      .eq('id', 1)
      .maybeSingle();

    if (!lockRow?.owner_user_id) {
      res.status(409).json({ error: 'Owner account not initialized in system_owner_lock.' });
      return;
    }

    if (req.query.tick === '1') {
      await runBackgroundSchedulerTick();
    }

    const status = await buildGoldMonitoringStatusReport(
      serviceClient,
      String(lockRow.owner_user_id)
    );
    res.json({
      daemon: getDaemonRuntimeState(),
      status,
    });
  });

  // Loopback-only end-to-end verification (real fetch + controlled breakout test + DB persistence + live [TEST] Telegram + dedup check)
  app.post('/api/internal/gold-pipeline-verify', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const serviceClient = createServiceClient();
    if (!serviceClient) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY not available.' });
      return;
    }

    const { data: lockRow } = await serviceClient
      .from('system_owner_lock')
      .select('owner_user_id')
      .eq('id', 1)
      .maybeSingle();

    if (!lockRow?.owner_user_id) {
      res.status(409).json({ error: 'Owner account not initialized in system_owner_lock.' });
      return;
    }

    try {
      const verification = await runEndToEndGoldVerification({
        db: serviceClient,
        ownerId: String(lockRow.owner_user_id),
        uiLanguage: 'ar',
        sendDailyReportTest: req.query.sendDailyReportTest === '1',
      });
      res.status(verification.ok ? 200 : 500).json(verification);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Read-only SQL schema blueprint: public ONLY prior to initial schema/owner setup, owner-only thereafter
  app.get('/api/setup/schema', async (req, res) => {
    const sendSchema = () => {
      const schemaPath = path.resolve(__dirname, 'supabase', 'schema.sql');
      if (!fs.existsSync(schemaPath)) {
        res.status(404).json({ error: 'Schema blueprint not found.' });
        return;
      }
      const sql = fs.readFileSync(schemaPath, 'utf8');
      res.json({ sql });
    };

    const sb = getSupabaseConfigStatus();
    if (!sb.configured) {
      sendSchema();
      return;
    }

    let initialized = true; // Fail-closed default if check throws unexpectedly
    try {
      const checkClient = createServiceClient() ?? createAnonClient();
      const { data: lockRow, error: lockErr } = await checkClient
        .from('system_owner_lock')
        .select('owner_user_id')
        .eq('id', 1)
        .maybeSingle();

      if (lockErr) {
        const code = (lockErr.code ?? '').toUpperCase();
        if (code === '42P01' || code === 'PGRST205') {
          initialized = false;
        } else {
          initialized = true;
        }
      } else {
        initialized = Boolean(lockRow?.owner_user_id);
      }
    } catch {
      initialized = true;
    }

    if (!initialized) {
      sendSchema();
      return;
    }

    await requireOwnerAuth(req, res, sendSchema);
  });

  // Stage 5 Provider-Independent SIP Webhooks (HMAC signature verified, exempt from browser CSRF Origin check)
  app.use('/api/telephony', (req, res, next) => {
    if (req.path.startsWith('/sip/')) {
      next();
      return;
    }
    verifyCsrfOrigin(req, res, next);
  }, telephonyRouter);

  // Stage 4 Telegram Bot Webhook (X-Telegram-Bot-Api-Secret-Token verified, exempt from browser CSRF Origin check)
  app.use('/api/telegram', telegramRouter);

  // Stage 6 24/7 Cron & Daily Health Runner (X-Cron-Secret / Bearer verified, exempt from browser CSRF Origin check)
  app.use('/api/cron', cronRouter);

  // FOMO Whale Copy Engine Phase 2 Webhook (X-Fomo-Webhook-Secret / Bearer verified, exempt from browser CSRF Origin check)
  app.use('/api/fomo', fomoRouter);

  // Loopback-only FOMO Phase 2 status report (zero secrets returned)
  app.get('/api/internal/fomo-status', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const serviceClient = createServiceClient();
    if (!serviceClient) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY not available.' });
      return;
    }

    const { data: lockRow } = await serviceClient
      .from('system_owner_lock')
      .select('owner_user_id')
      .eq('id', 1)
      .maybeSingle();

    if (!lockRow?.owner_user_id) {
      res.status(409).json({ error: 'Owner account not initialized in system_owner_lock.' });
      return;
    }

    try {
      const { watchlist, logId } = await getOrInitFomoWatchlist(
        serviceClient,
        String(lockRow.owner_user_id)
      );
      res.json({
        watchlistLogId: logId,
        watchlist,
        connectorStatus: getFomoConnectorStatus(watchlist),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Loopback-only FOMO Phase 2 7-test acceptance runner (synthetic tests clearly flagged, zero real trades)
  app.post('/api/internal/fomo-verify', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const serviceClient = createServiceClient();
    if (!serviceClient) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY not available.' });
      return;
    }

    const { data: lockRow } = await serviceClient
      .from('system_owner_lock')
      .select('owner_user_id')
      .eq('id', 1)
      .maybeSingle();

    if (!lockRow?.owner_user_id) {
      res.status(409).json({ error: 'Owner account not initialized in system_owner_lock.' });
      return;
    }

    try {
      const outcome = await runFomoPhase2AcceptanceTests(
        serviceClient,
        String(lockRow.owner_user_id)
      );
      res.status(outcome.ok ? 200 : 500).json(outcome);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Loopback-only Demo Trading Engine verification runner (DRY_RUN_ONLY, zero real trades)
  app.post('/api/internal/demo-verify', async (req, res) => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const isProxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);

    if (!isLoopback || isProxied) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const mode =
      req.body && typeof req.body === 'object' && (req.body as Record<string, unknown>).mode === 'supabase'
        ? 'supabase'
        : 'memory';

    try {
      if (mode === 'supabase') {
        const serviceClient = createServiceClient();
        if (!serviceClient) {
          res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY not available.' });
          return;
        }
        const { data: lockRow } = await serviceClient
          .from('system_owner_lock')
          .select('owner_user_id')
          .eq('id', 1)
          .maybeSingle();
        if (!lockRow?.owner_user_id) {
          res.status(409).json({ error: 'Owner account not initialized in system_owner_lock.' });
          return;
        }
        const report = await runDemoEngineVerificationSuite({
          store: createSupabaseDemoStore(serviceClient),
          ownerId: String(lockRow.owner_user_id),
          includeLiveBinanceFetch: true,
          includeSqlStaticAudit: true,
        });
        res.status(report.ok ? 200 : 500).json(report);
        return;
      }

      const report = await runDemoEngineVerificationSuite({
        includeLiveBinanceFetch: true,
        includeSqlStaticAudit: true,
      });
      res.status(report.ok ? 200 : 500).json(report);
    } catch (err) {
      if (isDemoSchemaMissingError(err)) {
        res.status(503).json({
          ok: false,
          schemaMissing: true,
          migrationFile: 'supabase/migrations/demo_trading_engine.sql',
          error: 'Demo Trading Engine tables are not applied in Supabase yet.',
        });
        return;
      }
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Browser-facing authenticated routes with CSRF origin validation
  app.use('/api/auth', verifyCsrfOrigin, authRouter);
  app.use('/api/workspace', verifyCsrfOrigin, workspaceRouter);
  app.use('/api/agent', verifyCsrfOrigin, agentRouter);
  app.use('/api/demo', verifyCsrfOrigin, demoRouter);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`J.A.R.V.I.S. server listening on http://0.0.0.0:${port}`);
    startBackgroundAutomationDaemon(60_000);
  });
}

startServer().catch((err) => {
  console.error('Failed to start J.A.R.V.I.S. server:', err);
  process.exit(1);
});
