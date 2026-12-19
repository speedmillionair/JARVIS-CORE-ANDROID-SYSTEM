const SECRET_DETECTION_PATTERNS: Array<{ pattern: RegExp; reasonAr: string; reasonEn: string }> = [
  {
    pattern: /\bsk-(?:or-v1-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
    reasonAr: 'يبدو النص كمفتاح API (مثل OpenRouter أو OpenAI).',
    reasonEn: 'Text looks like an API key (OpenRouter/OpenAI pattern).',
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{25,}\b/,
    reasonAr: 'يبدو النص كمفتاح Google / Gemini API.',
    reasonEn: 'Text looks like a Google/Gemini API key.',
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/,
    reasonAr: 'يبدو النص كرمز مصادقة GitHub.',
    reasonEn: 'Text looks like a GitHub access token.',
  },
  {
    pattern: /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{16,}\b/,
    reasonAr: 'يبدو النص كمفتاح Supabase سري.',
    reasonEn: 'Text looks like a Supabase API key.',
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    reasonAr: 'يبدو النص كرمز JWT مصادقة.',
    reasonEn: 'Text looks like a JWT authentication token.',
  },
  {
    pattern: /\b\d{8,11}:[A-Za-z0-9_-]{25,}\b/,
    reasonAr: 'يبدو النص كرمز Telegram Bot Token.',
    reasonEn: 'Text looks like a Telegram Bot Token.',
  },
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    reasonAr: 'يحتوي النص على مفتاح تشفير خاص.',
    reasonEn: 'Text contains a private cryptographic key.',
  },
  {
    pattern:
      /(?:^|[\s,;])(?:password|passwd|pwd|passcode|api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|openrouter[_-]?api[_-]?key|كلمة\s*(?:المرور|السر)|الرقم\s*السري|مفتاح\s*api)\s*[:=]\s*\S{4,}/i,
    reasonAr: 'يُمنع تخزين كلمات المرور أو مفاتيح API داخل الذاكرة.',
    reasonEn: 'Storing passwords, passcodes, or API keys in memory is strictly blocked.',
  },
];

export function containsSensitiveSecret(
  text: string,
  language: 'ar' | 'en' = 'ar'
): { hasSecret: boolean; reason: string | null } {
  const trimmed = (text ?? '').trim();
  if (!trimmed) {
    return { hasSecret: false, reason: null };
  }

  for (const rule of SECRET_DETECTION_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return {
        hasSecret: true,
        reason: language === 'ar' ? rule.reasonAr : rule.reasonEn,
      };
    }
  }
  return { hasSecret: false, reason: null };
}

export function redactSecrets(input: string): string {
  if (!input) return '';
  let output = input;
  output = output.replace(/\bBearer\s+[A-Za-z0-9._-]{16,}/gi, 'Bearer [REDACTED]');
  output = output.replace(/\bsk-(?:or-v1-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]');
  output = output.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_KEY]');
  output = output.replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_SB_KEY]');
  output = output.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]');
  output = output.replace(/\b\d{8,11}:[A-Za-z0-9_-]{25,}\b/g, '[REDACTED_TG_TOKEN]');
  output = output.replace(
    /((?:apikey|authorization|x-jarvis-service-key|x-cron-secret|api_?key|password|secret)\s*[:=]\s*["']?)[^\s"',}]+/gi,
    '$1[REDACTED]'
  );
  return output;
}

export function sanitizePayloadForLog(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[TRUNCATED]';
  if (typeof value === 'string') {
    return redactSecrets(value).slice(0, 4000);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizePayloadForLog(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (
        lower.includes('password') ||
        lower.includes('secret') ||
        lower.includes('apikey') ||
        lower.includes('api_key') ||
        lower.includes('access_token') ||
        lower.includes('refresh_token') ||
        lower === 'authorization' ||
        lower === 'jwt'
      ) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizePayloadForLog(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}
