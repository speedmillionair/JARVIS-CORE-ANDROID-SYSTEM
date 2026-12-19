import crypto from 'crypto';

export interface NormalizedSipWebhookEvent {
  provider: string;
  providerCallId: string;
  direction: 'inbound' | 'outbound';
  fromNumber: string;
  toNumber: string;
  status: string;
  transcriptChunk?: {
    speaker: string;
    text: string;
    timestamp: string;
  };
  summary?: string;
}

export interface TelephonyAdapter {
  readonly providerName: string;
  verifySignature(rawBody: string, signatureHeader: string | undefined): boolean;
  normalizeEvent(payload: Record<string, unknown>, defaultDirection?: 'inbound' | 'outbound'): NormalizedSipWebhookEvent;
}

export function isValidE164Phone(phone: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(phone.trim());
}

export function isSaudiPhoneCompatible(phone: string): boolean {
  return /^\+966[0-9]{8,9}$/.test(phone.trim());
}

export class GenericSipWebhookAdapter implements TelephonyAdapter {
  readonly providerName: string;

  constructor(providerName = 'generic_sip') {
    this.providerName = providerName;
  }

  verifySignature(rawBody: string, signatureHeader: string | undefined): boolean {
    const secret = process.env.SIP_WEBHOOK_SECRET?.trim();
    if (!secret || !signatureHeader) {
      return false;
    }
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const provided = signatureHeader.replace(/^sha256=/i, '').trim();
    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');
    if (expectedBuf.length !== providedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, providedBuf);
  }

  normalizeEvent(
    payload: Record<string, unknown>,
    defaultDirection: 'inbound' | 'outbound' = 'inbound'
  ): NormalizedSipWebhookEvent {
    const provider =
      typeof payload.provider === 'string' && payload.provider.trim()
        ? payload.provider.trim().slice(0, 64)
        : this.providerName;
    const providerCallId =
      typeof payload.callId === 'string' && payload.callId.trim()
        ? payload.callId.trim().slice(0, 128)
        : 'unknown-call';
    const direction = payload.direction === 'outbound' ? 'outbound' : defaultDirection;
    const fromNumber =
      typeof payload.from === 'string' ? payload.from.trim().slice(0, 32) : '';
    const toNumber =
      typeof payload.to === 'string' ? payload.to.trim().slice(0, 32) : '';
    const status =
      typeof payload.status === 'string' && payload.status.trim()
        ? payload.status.trim().slice(0, 48)
        : 'received';

    let transcriptChunk: NormalizedSipWebhookEvent['transcriptChunk'];
    if (
      payload.transcript &&
      typeof payload.transcript === 'object' &&
      !Array.isArray(payload.transcript)
    ) {
      const t = payload.transcript as Record<string, unknown>;
      if (typeof t.text === 'string' && t.text.trim()) {
        transcriptChunk = {
          speaker: typeof t.speaker === 'string' ? t.speaker.slice(0, 32) : 'caller',
          text: t.text.trim().slice(0, 4000),
          timestamp:
            typeof t.timestamp === 'string' ? t.timestamp : new Date().toISOString(),
        };
      }
    }

    const summary =
      typeof payload.summary === 'string' && payload.summary.trim()
        ? payload.summary.trim().slice(0, 4000)
        : undefined;

    return {
      provider,
      providerCallId,
      direction,
      fromNumber,
      toNumber,
      status,
      transcriptChunk,
      summary,
    };
  }
}

export const genericSipAdapter = new GenericSipWebhookAdapter();
