import { Router } from 'express';
import { createServiceClient } from '../supabase.ts';
import { mintBackgroundOwnerJwt, runSwiftActionAgent } from '../agent/swiftActionEngine.ts';
import { runJarvisAgent } from '../agent/jarvisAgent.ts';
import { tryFastPathCommand } from '../agent/fastPath.ts';
import {
  isAuthorizedTelegramChat,
  isTelegramConfigured,
  parseTelegramUpdate,
  sendTelegramMessage,
  verifyTelegramWebhookSecret,
} from '../integrations/telegram.ts';
import { sendDedupedTelegramAlert } from '../notifications/alertDedup.ts';
import { redactSecrets, sanitizePayloadForLog } from '../security/guards.ts';
import type { AppLanguage } from '../types.ts';

export const telegramRouter = Router();

const processedUpdateIds = new Set<number>();
const inFlightUpdateIds = new Set<number>();

function markUpdateProcessed(updateId: number): void {
  processedUpdateIds.add(updateId);
  if (processedUpdateIds.size > 500) {
    const oldest = processedUpdateIds.values().next().value;
    if (typeof oldest === 'number') {
      processedUpdateIds.delete(oldest);
    }
  }
}

telegramRouter.post('/webhook', async (req, res) => {
  const secretCheck = verifyTelegramWebhookSecret(
    req.header('x-telegram-bot-api-secret-token')
  );

  if (!secretCheck.configured) {
    res.status(503).json({
      error: 'TELEGRAM_WEBHOOK_SECRET is not configured on the server.',
    });
    return;
  }

  if (!secretCheck.valid) {
    res.status(401).json({ error: 'Invalid Telegram webhook secret token.' });
    return;
  }

  if (!isTelegramConfigured()) {
    res.status(503).json({
      error: 'TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be configured on the server.',
    });
    return;
  }

  const parsed = parseTelegramUpdate(req.body);
  if (!parsed) {
    // Acknowledge non-text updates so Telegram does not continuously retry them
    res.status(200).json({ ok: true, ignored: true });
    return;
  }

  if (!isAuthorizedTelegramChat(parsed.chatId)) {
    res.status(403).json({ error: 'Unauthorized Telegram chat.' });
    return;
  }

  const claimedUpdateId = parsed.updateId;
  if (claimedUpdateId !== null) {
    if (processedUpdateIds.has(claimedUpdateId) || inFlightUpdateIds.has(claimedUpdateId)) {
      res.status(200).json({ ok: true, duplicate: true });
      return;
    }
    inFlightUpdateIds.add(claimedUpdateId);
  }

  let ownerIdForCatch: string | null = null;
  let conversationIdForCatch: string | null = null;
  let uiLanguageForCatch: AppLanguage = 'ar';
  let serviceClient: ReturnType<typeof createServiceClient> = null;

  try {
    serviceClient = createServiceClient();
    if (!serviceClient) {
      res.status(503).json({
        error: 'SUPABASE_SERVICE_ROLE_KEY is required to process Telegram commands.',
      });
      return;
    }

    const { data: lockRow, error: lockErr } = await serviceClient
      .from('system_owner_lock')
      .select('owner_user_id')
      .eq('id', 1)
      .maybeSingle();

    if (lockErr || !lockRow?.owner_user_id) {
      res.status(409).json({
        error: 'Owner account is not initialized yet. Sign in via the web app first.',
      });
      return;
    }

    const ownerId = lockRow.owner_user_id as string;
    ownerIdForCatch = ownerId;

    // Durable deduplication across Cloud Run cold starts via execution_logs
    if (parsed.updateId !== null) {
      const { data: priorUpdate } = await serviceClient
        .from('execution_logs')
        .select('id')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'telegram_webhook_reply')
        .contains('input_payload', { update_id: parsed.updateId })
        .limit(1)
        .maybeSingle();

      if (priorUpdate) {
        markUpdateProcessed(parsed.updateId);
        res.status(200).json({ ok: true, duplicate: true });
        return;
      }
    }

    // Resolve owner language & timezone preferences from existing owner_preferences table
    const { data: prefs } = await serviceClient
      .from('owner_preferences')
      .select('language, timezone')
      .eq('owner_id', ownerId)
      .maybeSingle();

    const uiLanguage: AppLanguage = prefs?.language === 'en' ? 'en' : 'ar';
    uiLanguageForCatch = uiLanguage;
    void prefs?.timezone;

    // Reuse existing Telegram conversation in conversations table (zero schema changes)
    const { data: existingConv } = await serviceClient
      .from('conversations')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('title', 'Telegram Command Channel')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    let conversationId = existingConv?.id as string | undefined;

    if (!conversationId) {
      const { data: createdConv, error: convErr } = await serviceClient
        .from('conversations')
        .insert({
          owner_id: ownerId,
          title: 'Telegram Command Channel',
          language: uiLanguage,
        })
        .select('id')
        .single();

      if (convErr || !createdConv) {
        res.status(500).json({ error: convErr?.message ?? 'Failed to open Telegram thread.' });
        return;
      }
      conversationId = createdConv.id as string;
    } else {
      await serviceClient
        .from('conversations')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', conversationId);
    }

    conversationIdForCatch = conversationId;

    // Persist incoming Telegram message
    await serviceClient.from('messages').insert({
      owner_id: ownerId,
      conversation_id: conversationId,
      role: 'user',
      content: parsed.text,
      sources: [],
      tool_events: [],
    });

    if (parsed.updateId !== null) {
      markUpdateProcessed(parsed.updateId);
    }

    // Zero-token fast path for gold price/breakout, tasks, projects, jobs, health, and help
    const fastResult = await tryFastPathCommand({
      db: serviceClient,
      ownerId,
      userMessage: parsed.text,
      uiLanguage,
    });

    if (fastResult) {
      await serviceClient.from('messages').insert({
        owner_id: ownerId,
        conversation_id: conversationId,
        role: 'assistant',
        content: fastResult.replyText,
        sources: [],
        tool_events: fastResult.toolEvents,
      });

      const delivery = await sendTelegramMessage(fastResult.replyText);
      await serviceClient.from('execution_logs').insert({
        owner_id: ownerId,
        conversation_id: conversationId,
        tool_name: 'telegram_webhook_reply',
        action_summary: delivery.ok
          ? `Fast-path Telegram reply (${fastResult.commandType}, 0 tokens)`
          : 'Failed to deliver fast-path Telegram reply',
        status: delivery.ok ? 'success' : 'failed',
        input_payload: { update_id: parsed.updateId, fastPath: fastResult.commandType },
        output_payload: {
          message_id: delivery.messageId ?? null,
          programmatic: true,
          usage: fastResult.usage,
        },
        error_message: delivery.ok ? null : (delivery.error ?? 'Delivery failed.'),
      });

      res.status(200).json({ ok: true, delivered: delivery.ok, fastPath: fastResult.commandType });
      return;
    }

    const useGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    let agentResult: {
      engine: 'gemini_interactions' | 'swift_action';
      replyText: string;
      sources: Array<{ title: string; uri: string }>;
      toolEvents: import('../types.ts').ToolEventSummary[];
      executionLogIds: string[];
      approvalsQueued: number;
      usage: import('../types.ts').GeminiUsageSummary;
    };

    if (useGemini) {
      const geminiRes = await runJarvisAgent({
        db: serviceClient,
        ownerId,
        conversationId,
        userMessage: parsed.text,
        uiLanguage,
        channel: 'telegram',
      });
      agentResult = {
        engine: 'gemini_interactions',
        replyText: geminiRes.replyText,
        sources: geminiRes.sources,
        toolEvents: geminiRes.toolEvents,
        executionLogIds: geminiRes.executionLogIds,
        approvalsQueued: geminiRes.createdApprovals.length,
        usage: geminiRes.usage,
      };
    } else {
      const bgSession = await mintBackgroundOwnerJwt(serviceClient);
      if (!bgSession) {
        const noJwtMsg =
          uiLanguage === 'ar'
            ? 'يتطلب محرك swift-action جلسة Supabase Auth JWT نشطة للمالك. استخدم الأوامر السريعة (/gold, /tasks, /projects, /health) أو افتح لوحة J.A.R.V.I.S. عبر المتصفح.'
            : 'swift-action requires an active Supabase Auth user JWT session. Use quick commands (/gold, /tasks, /projects, /health) or open the J.A.R.V.I.S. web app.';
        const delivery = await sendTelegramMessage(noJwtMsg);
        await serviceClient.from('execution_logs').insert({
          owner_id: ownerId,
          conversation_id: conversationId,
          tool_name: 'telegram_webhook_reply',
          action_summary: 'Unable to mint owner JWT for swift-action (early exit logged)',
          status: 'failed',
          input_payload: sanitizePayloadForLog({
            update_id: parsed.updateId,
            engine: 'swift_action',
            reason: 'missing_background_owner_jwt',
          }),
          output_payload: {
            message_id: delivery.messageId ?? null,
            delivered: delivery.ok,
            noBlindRetry: true,
          },
          error_message: delivery.ok
            ? 'Unable to mint owner JWT for swift-action.'
            : redactSecrets(delivery.error ?? 'Unable to mint owner JWT and failed to deliver notice.'),
        });
        res.status(200).json({ ok: false, error: 'Unable to mint owner JWT for swift-action.' });
        return;
      }

      const swiftRes = await runSwiftActionAgent({
        db: serviceClient,
        ownerId,
        userJwt: bgSession.jwt,
        conversationId,
        userMessage: parsed.text,
        task: 'chat',
        uiLanguage,
      });
      agentResult = {
        engine: 'swift_action',
        replyText: swiftRes.replyText,
        sources: [],
        toolEvents: swiftRes.toolEvents,
        executionLogIds: [],
        approvalsQueued: 0,
        usage: swiftRes.usage,
      };
    }

    const outboundText = agentResult.replyText;

    await serviceClient.from('messages').insert({
      owner_id: ownerId,
      conversation_id: conversationId,
      role: 'assistant',
      content: outboundText,
      sources: agentResult.sources,
      tool_events: agentResult.toolEvents,
    });

    const delivery = await sendTelegramMessage(outboundText);
    const calledNames = agentResult.toolEvents.map((t) => t.toolName);
    await serviceClient.from('execution_logs').insert({
      owner_id: ownerId,
      conversation_id: conversationId,
      tool_name: 'telegram_webhook_reply',
      action_summary: delivery.ok
        ? `Replied to Telegram command via ${agentResult.engine} (#${delivery.messageId ?? 'ok'})`
        : 'Failed to deliver Telegram webhook reply',
      status: delivery.ok ? 'success' : 'failed',
      input_payload: sanitizePayloadForLog({ update_id: parsed.updateId, engine: agentResult.engine }),
      output_payload: sanitizePayloadForLog(
        delivery.ok
          ? {
              message_id: delivery.messageId ?? null,
              engine: agentResult.engine,
              toolCalls: calledNames,
              executionLogIds: agentResult.executionLogIds,
              usage: agentResult.usage,
            }
          : { engine: agentResult.engine, usage: agentResult.usage }
      ),
      error_message: delivery.ok ? null : redactSecrets(delivery.error ?? 'Delivery failed.'),
    });

    res.status(200).json({
      ok: true,
      delivered: delivery.ok,
      engine: agentResult.engine,
      approvalsQueued: agentResult.approvalsQueued,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Telegram webhook processing failed.';
    const message = redactSecrets(rawMsg);

    if (ownerIdForCatch && serviceClient) {
      await serviceClient.from('execution_logs').insert({
        owner_id: ownerIdForCatch,
        conversation_id: conversationIdForCatch,
        tool_name: 'telegram_webhook_reply',
        action_summary: 'Telegram swift-action command failed (no blind retry)',
        status: 'failed',
        input_payload: sanitizePayloadForLog({ update_id: parsed.updateId }),
        output_payload: { noBlindRetry: true },
        error_message: message,
      });

      const alertKey =
        parsed.updateId !== null
          ? `tg_cmd_err:${parsed.updateId}`
          : `tg_cmd_outage:${Math.floor(Date.now() / (15 * 60_000))}`;

      await sendDedupedTelegramAlert({
        db: serviceClient,
        ownerId: ownerIdForCatch,
        alertKey,
        cooldownMinutes: 30,
        summary: 'Telegram swift-action command failure notice',
        text:
          uiLanguageForCatch === 'ar'
            ? `تنبيه J.A.R.V.I.S.: تعذّر إتمام ردّك عبر swift-action.\nالسبب: ${message}`
            : `J.A.R.V.I.S. Alert: Could not complete your request via swift-action.\nReason: ${message}`,
      });
    }

    // Acknowledge with 200 once logged & alerted so Telegram stops infinitely retrying the same update_id
    res.status(200).json({ ok: false, alerted: Boolean(ownerIdForCatch), error: message });
  } finally {
    if (claimedUpdateId !== null) {
      inFlightUpdateIds.delete(claimedUpdateId);
    }
  }
});
