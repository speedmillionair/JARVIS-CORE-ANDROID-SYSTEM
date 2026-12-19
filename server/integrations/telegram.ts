import crypto from 'crypto';

export interface TelegramSendResult {
  ok: boolean;
  messageId?: number;
  error?: string;
}

export interface ParsedTelegramUpdate {
  updateId: number | null;
  chatId: string;
  userId: string;
  text: string;
  username: string | null;
}

export function isTelegramConfigured(): boolean {
  return Boolean(
    process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()
  );
}

export function isTelegramWebhookSecretConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim());
}

export function verifyTelegramWebhookSecret(providedHeader: string | undefined): {
  configured: boolean;
  valid: boolean;
} {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? '';
  if (!expected) {
    return { configured: false, valid: false };
  }
  const provided = (providedHeader ?? '').trim();
  if (!provided) {
    return { configured: true, valid: false };
  }

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return { configured: true, valid: false };
  }

  return {
    configured: true,
    valid: crypto.timingSafeEqual(expectedBuf, providedBuf),
  };
}

export function isAuthorizedTelegramChat(chatId: string): boolean {
  const expectedChatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? '';
  if (!expectedChatId || !chatId.trim()) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedChatId, 'utf8');
  const providedBuf = Buffer.from(chatId.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function parseTelegramUpdate(body: unknown): ParsedTelegramUpdate | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }

  const payload = body as Record<string, unknown>;
  const updateId = typeof payload.update_id === 'number' ? payload.update_id : null;
  const rawMessage =
    (payload.message && typeof payload.message === 'object' ? payload.message : null) ??
    (payload.edited_message && typeof payload.edited_message === 'object'
      ? payload.edited_message
      : null);

  if (!rawMessage || Array.isArray(rawMessage)) {
    return null;
  }

  const msg = rawMessage as Record<string, unknown>;
  const chat =
    msg.chat && typeof msg.chat === 'object' && !Array.isArray(msg.chat)
      ? (msg.chat as Record<string, unknown>)
      : null;
  const from =
    msg.from && typeof msg.from === 'object' && !Array.isArray(msg.from)
      ? (msg.from as Record<string, unknown>)
      : null;

  const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 8000) : '';
  const chatId =
    typeof chat?.id === 'number' || typeof chat?.id === 'string' ? String(chat.id) : '';
  const userId =
    typeof from?.id === 'number' || typeof from?.id === 'string' ? String(from.id) : '';
  const username = typeof from?.username === 'string' ? from.username : null;

  if (!chatId || !text) {
    return null;
  }

  return {
    updateId,
    chatId,
    userId,
    text,
    username,
  };
}

export async function sendTelegramMessage(text: string): Promise<TelegramSendResult> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();

  if (!token || !chatId) {
    return {
      ok: false,
      error: 'Telegram Bot credentials are not configured on the server.',
    };
  }

  const trimmed = text.trim().slice(0, 4000);
  if (!trimmed) {
    return {
      ok: false,
      error: 'Message text cannot be empty.',
    };
  }

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: trimmed,
        }),
      }
    );

    const json = (await res.json()) as {
      ok?: boolean;
      result?: { message_id?: number };
      description?: string;
    };

    if (!res.ok || !json.ok) {
      return {
        ok: false,
        error: json.description ?? `Telegram API returned HTTP ${res.status}.`,
      };
    }

    return {
      ok: true,
      messageId: json.result?.message_id,
    };
  } catch {
    return {
      ok: false,
      error: 'Network error while reaching Telegram Bot API.',
    };
  }
}
