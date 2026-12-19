import { Router, type Response } from 'express';
import { requireOwnerAuth, type AuthenticatedRequest } from '../supabase.ts';
import { runJarvisAgent } from '../agent/jarvisAgent.ts';
import { runSwiftActionAgent } from '../agent/swiftActionEngine.ts';
import { tryFastPathCommand } from '../agent/fastPath.ts';
import { redactSecrets, sanitizePayloadForLog } from '../security/guards.ts';
import type { AiTaskType } from '../types.ts';

export const agentRouter = Router();

agentRouter.use(requireOwnerAuth);

agentRouter.post('/command', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const userJwt = req.accessToken ?? '';
  const body = (req.body ?? {}) as Record<string, unknown>;

  const rawPrompt = typeof body.message === 'string' ? body.message.trim() : '';
  if (!rawPrompt || rawPrompt.length > 8000) {
    res.status(400).json({ error: 'Command message must be between 1 and 8000 characters.' });
    return;
  }

  const uiLanguage = body.language === 'en' ? 'en' : 'ar';
  const task: AiTaskType =
    body.task === 'vision' || body.task === 'coding' ? body.task : 'chat';
  const preferredModel =
    typeof body.model === 'string' && body.model.trim()
      ? body.model.trim().slice(0, 120)
      : undefined;

  const imageDataUrl =
    typeof body.imageDataUrl === 'string' &&
    /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(body.imageDataUrl.trim()) &&
    body.imageDataUrl.length <= 6_000_000
      ? body.imageDataUrl.trim()
      : null;

  if (body.imageDataUrl && !imageDataUrl) {
    res.status(400).json({ error: 'Invalid or oversized image payload (max 4MB PNG/JPEG/WebP).' });
    return;
  }

  let conversationId =
    typeof body.conversationId === 'string' && body.conversationId.trim()
      ? body.conversationId.trim()
      : '';

  // Configure SSE response stream for real-time assistant status updates
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (eventName: string, payload: unknown) => {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    if (!conversationId) {
      const titleSnippet = rawPrompt.slice(0, 56) + (rawPrompt.length > 56 ? '…' : '');
      const { data: conv, error: convErr } = await db
        .from('conversations')
        .insert({
          owner_id: userId,
          title: titleSnippet,
          language: uiLanguage,
        })
        .select('*')
        .single();

      if (convErr || !conv) {
        sendEvent('error', { error: convErr?.message ?? 'Failed to create conversation.' });
        res.end();
        return;
      }
      conversationId = conv.id;
      sendEvent('conversation', { conversation: conv });
    } else {
      await db
        .from('conversations')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', conversationId)
        .eq('owner_id', userId);
    }

    const storedUserText =
      task === 'vision' && imageDataUrl
        ? `${rawPrompt}\n[Image attached for vision analysis]`
        : rawPrompt;

    const { data: userMsgRow, error: userMsgErr } = await db
      .from('messages')
      .insert({
        owner_id: userId,
        conversation_id: conversationId,
        role: 'user',
        content: storedUserText,
        sources: [],
        tool_events: [],
      })
      .select('*')
      .single();

    if (userMsgErr) {
      sendEvent('error', { error: userMsgErr.message });
      res.end();
      return;
    }

    sendEvent('user_message', { message: userMsgRow });

    const startedAt = Date.now();
    // Preserve zero-token programmatic commands (/gold, /tasks, /projects, /jobs, /health, /help)
    const fastResult =
      task === 'chat' && !imageDataUrl
        ? await tryFastPathCommand({
            db,
            ownerId: userId,
            userMessage: rawPrompt,
            uiLanguage,
          })
        : null;

    if (fastResult) {
      for (const te of fastResult.toolEvents) {
        sendEvent('tool_event', { toolEvent: te });
      }

      const { data: assistantMsgRow, error: assistErr } = await db
        .from('messages')
        .insert({
          owner_id: userId,
          conversation_id: conversationId,
          role: 'assistant',
          content: fastResult.replyText,
          sources: [],
          tool_events: fastResult.toolEvents,
        })
        .select('*')
        .single();

      if (assistErr) {
        sendEvent('error', { error: assistErr.message });
        res.end();
        return;
      }

      await db.from('execution_logs').insert({
        owner_id: userId,
        conversation_id: conversationId,
        tool_name: `fast_path_${fastResult.commandType}`,
        action_summary: `Handled "${fastResult.commandType}" programmatically (0 AI tokens)`,
        status: 'success',
        input_payload: sanitizePayloadForLog({ channel: 'web', fastPath: fastResult.commandType }),
        output_payload: sanitizePayloadForLog({ programmatic: true, usage: fastResult.usage }),
        duration_ms: Date.now() - startedAt,
      });

      sendEvent('done', {
        conversationId,
        message: assistantMsgRow,
        createdApprovals: [],
      });
      res.end();
      return;
    }

    // Execute Autonomous Agent with multi-step tool execution loop via Gemini Interactions API
    const useGeminiAgent = Boolean(process.env.GEMINI_API_KEY?.trim());

    let agentResult: {
      engine: 'gemini_interactions' | 'swift_action';
      replyText: string;
      sources: Array<{ title: string; uri: string }>;
      toolEvents: import('../types.ts').ToolEventSummary[];
      executionLogIds: string[];
      createdApprovals: import('../types.ts').ToolApprovalRecord[];
      usage: import('../types.ts').GeminiUsageSummary;
    };

    if (useGeminiAgent) {
      const geminiRes = await runJarvisAgent({
        db,
        ownerId: userId,
        conversationId,
        userMessage: rawPrompt,
        uiLanguage,
        imageDataUrl,
        channel: 'web',
        onProgress: (ev) => {
          if (ev.type === 'status' && ev.status) {
            sendEvent('status', { status: ev.status });
          } else if (ev.type === 'tool_event' && ev.toolEvent) {
            sendEvent('tool_event', { toolEvent: ev.toolEvent });
          }
        },
      });
      agentResult = {
        engine: 'gemini_interactions',
        replyText: geminiRes.replyText,
        sources: geminiRes.sources,
        toolEvents: geminiRes.toolEvents,
        executionLogIds: geminiRes.executionLogIds,
        createdApprovals: geminiRes.createdApprovals,
        usage: geminiRes.usage,
      };
    } else {
      const swiftRes = await runSwiftActionAgent({
        db,
        ownerId: userId,
        userJwt,
        conversationId,
        userMessage: rawPrompt,
        task,
        imageDataUrl,
        uiLanguage,
        preferredModel,
        onProgress: (ev) => {
          if (ev.type === 'status' && ev.status) {
            sendEvent('status', { status: ev.status });
          } else if (ev.type === 'tool_event' && ev.toolEvent) {
            sendEvent('tool_event', { toolEvent: ev.toolEvent });
          }
        },
      });
      agentResult = {
        engine: 'swift_action',
        replyText: swiftRes.replyText,
        sources: [],
        toolEvents: swiftRes.toolEvents,
        executionLogIds: [],
        createdApprovals: [],
        usage: swiftRes.usage,
      };
    }

    const { data: assistantMsgRow, error: assistErr } = await db
      .from('messages')
      .insert({
        owner_id: userId,
        conversation_id: conversationId,
        role: 'assistant',
        content: agentResult.replyText,
        sources: agentResult.sources,
        tool_events: agentResult.toolEvents,
      })
      .select('*')
      .single();

    if (assistErr) {
      sendEvent('error', { error: assistErr.message });
      res.end();
      return;
    }

    const turnToolName =
      agentResult.engine === 'gemini_interactions' ? 'gemini_agent_turn' : 'swift_action_turn';
    const calledNames = agentResult.toolEvents.map((t) => t.toolName);

    await db.from('execution_logs').insert({
      owner_id: userId,
      conversation_id: conversationId,
      tool_name: turnToolName,
      action_summary:
        agentResult.engine === 'gemini_interactions'
          ? `Gemini (${agentResult.usage.model}) turn completed · tools: [${calledNames.join(', ') || 'none'}] · ${agentResult.usage.totalTokens} tokens`
          : `swift-action (${task}) completed (${agentResult.usage.totalTokens} tokens · ${agentResult.usage.model})`,
      status: 'success',
      input_payload: sanitizePayloadForLog({
        channel: 'web',
        task,
        hasImage: Boolean(imageDataUrl),
        engine: agentResult.engine,
        model: agentResult.usage.model,
      }),
      output_payload: sanitizePayloadForLog({
        engine: agentResult.engine,
        toolCalls: calledNames,
        executionLogIds: agentResult.executionLogIds,
        usage: agentResult.usage,
      }),
      duration_ms: Date.now() - startedAt,
    });

    sendEvent('done', {
      conversationId,
      message: assistantMsgRow,
      createdApprovals: agentResult.createdApprovals,
      executionLogIds: agentResult.executionLogIds,
    });
    res.end();
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Agent execution error.';
    const message = redactSecrets(rawMsg);
    const turnToolName = process.env.GEMINI_API_KEY?.trim() ? 'gemini_agent_turn' : 'swift_action_turn';

    try {
      await db.from('execution_logs').insert({
        owner_id: userId,
        conversation_id: conversationId || null,
        tool_name: turnToolName,
        action_summary: `${turnToolName} (${task}) request failed`,
        status: 'failed',
        input_payload: sanitizePayloadForLog({
          channel: 'web',
          task,
          hasImage: Boolean(imageDataUrl),
        }),
        output_payload: { noBlindRetry: true },
        error_message: message,
      });
    } catch {
      // Never block SSE error emission
    }

    sendEvent('error', { error: message });
    res.end();
  }
});

