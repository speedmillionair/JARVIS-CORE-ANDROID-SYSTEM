import express, { Router, type Response } from 'express';
import { createServiceClient, requireOwnerAuth, type AuthenticatedRequest } from '../supabase.ts';
import { genericSipAdapter, isSaudiPhoneCompatible, isValidE164Phone } from '../telephony/sipAdapter.ts';

export const telephonyRouter = Router();

// Protected owner read endpoint for call logs and Stage 5 readiness status
telephonyRouter.get('/calls', requireOwnerAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('call_sessions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(60);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }

  res.json({
    calls: data ?? [],
    architecture: {
      stage: 5,
      liveTelephonyEnabled: false,
      providerMode: 'generic_sip_webhook',
      sipWebhookConfigured: Boolean(process.env.SIP_WEBHOOK_SECRET?.trim()),
      saudiE164Compatible: true,
      supportedPrefixExample: '+966',
      endpoints: [
        '/api/telephony/sip/inbound',
        '/api/telephony/sip/outbound',
        '/api/telephony/sip/events',
      ],
    },
  });
});

// Provider-independent SIP webhook ingestion endpoints (Stage 5 architecture)
// Requires SIP_WEBHOOK_SECRET HMAC signature and service role owner lock resolution.
async function handleSipWebhook(
  req: express.Request,
  res: Response,
  defaultDirection: 'inbound' | 'outbound'
): Promise<void> {
  if (!process.env.SIP_WEBHOOK_SECRET?.trim()) {
    res.status(503).json({
      error: 'Stage 5 SIP telephony webhooks are staged and awaiting provider + SIP_WEBHOOK_SECRET configuration. No live call action was taken.',
    });
    return;
  }

  const rawBody = (req as express.Request & { rawBody?: string }).rawBody;
  if (typeof rawBody !== 'string') {
    res.status(400).json({ error: 'Raw request body is required for SIP webhook HMAC verification.' });
    return;
  }
  const signature = req.header('x-jarvis-signature');
  if (!genericSipAdapter.verifySignature(rawBody, signature)) {
    res.status(401).json({ error: 'Invalid SIP webhook signature.' });
    return;
  }

  const serviceClient = createServiceClient();
  if (!serviceClient) {
    res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required to ingest asynchronous SIP webhooks.' });
    return;
  }

  const { data: lockRow } = await serviceClient
    .from('system_owner_lock')
    .select('owner_user_id')
    .eq('id', 1)
    .maybeSingle();

  if (!lockRow?.owner_user_id) {
    res.status(409).json({ error: 'No owner account has claimed this J.A.R.V.I.S. instance yet.' });
    return;
  }

  const parsedPayload =
    typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {};
  const normalized = genericSipAdapter.normalizeEvent(parsedPayload, defaultDirection);

  if (!isValidE164Phone(normalized.fromNumber) && !isValidE164Phone(normalized.toNumber)) {
    res.status(400).json({ error: 'Expected valid E.164 phone numbers (e.g., +9665XXXXXXXX).' });
    return;
  }

  const ownerId = lockRow.owner_user_id as string;

  const { data: existingCall } = await serviceClient
    .from('call_sessions')
    .select('*')
    .eq('owner_id', ownerId)
    .eq('provider_call_id', normalized.providerCallId)
    .maybeSingle();

  if (existingCall) {
    const existingTranscript = Array.isArray(existingCall.transcript) ? existingCall.transcript : [];
    const nextTranscript = normalized.transcriptChunk
      ? [...existingTranscript, normalized.transcriptChunk]
      : existingTranscript;

    const { data: updated, error: updateErr } = await serviceClient
      .from('call_sessions')
      .update({
        status: normalized.status,
        transcript: nextTranscript,
        summary: normalized.summary ?? existingCall.summary,
        ended_at: normalized.status === 'completed' || normalized.status === 'failed'
          ? new Date().toISOString()
          : existingCall.ended_at,
      })
      .eq('id', existingCall.id)
      .select('*')
      .single();

    if (updateErr) {
      res.status(500).json({ error: updateErr.message });
      return;
    }

    await serviceClient.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'sip_webhook_event',
      action_summary: `SIP ${normalized.direction} call (${normalized.providerCallId}) -> ${normalized.status}`,
      status: 'success',
      input_payload: {
        provider: normalized.provider,
        saudiNumberDetected:
          isSaudiPhoneCompatible(normalized.fromNumber) || isSaudiPhoneCompatible(normalized.toNumber),
      },
      output_payload: { call_session_id: updated.id, status: updated.status },
    });

    res.json({ ok: true, call: updated });
    return;
  }

  const { data: inserted, error: insertErr } = await serviceClient
    .from('call_sessions')
    .insert({
      owner_id: ownerId,
      provider: normalized.provider,
      provider_call_id: normalized.providerCallId,
      direction: normalized.direction,
      from_number: normalized.fromNumber,
      to_number: normalized.toNumber,
      status: normalized.status,
      transcript: normalized.transcriptChunk ? [normalized.transcriptChunk] : [],
      summary: normalized.summary ?? null,
      started_at: new Date().toISOString(),
    })
    .select('*')
    .single();

  if (insertErr) {
    res.status(500).json({ error: insertErr.message });
    return;
  }

  await serviceClient.from('execution_logs').insert({
    owner_id: ownerId,
    tool_name: 'sip_webhook_create',
    action_summary: `SIP ${normalized.direction} call session recorded (${normalized.providerCallId})`,
    status: 'success',
    input_payload: {
      provider: normalized.provider,
      direction: normalized.direction,
      saudiNumberDetected:
        isSaudiPhoneCompatible(normalized.fromNumber) || isSaudiPhoneCompatible(normalized.toNumber),
    },
    output_payload: { call_session_id: inserted.id, status: inserted.status },
  });

  res.status(201).json({ ok: true, call: inserted });
}

telephonyRouter.post('/sip/inbound', (req, res) => {
  void handleSipWebhook(req, res, 'inbound');
});

telephonyRouter.post('/sip/outbound', (req, res) => {
  void handleSipWebhook(req, res, 'outbound');
});

telephonyRouter.post('/sip/events', (req, res) => {
  void handleSipWebhook(req, res, 'inbound');
});
