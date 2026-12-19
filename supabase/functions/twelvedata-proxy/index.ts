// Supabase Edge Function: twelvedata-proxy
// Deploy to your Supabase project and store TWELVE_DATA_API_KEY in:
// Supabase Dashboard -> Edge Functions -> Secrets -> TWELVE_DATA_API_KEY

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-jarvis-service-key',
      },
    });
  }

  if (req.method !== 'POST') {
    return Response.json({ ok: false, error: 'Method not allowed.' }, { status: 405 });
  }

  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const providedServiceKey = req.headers.get('x-jarvis-service-key') ?? '';
  const authHeader = req.headers.get('authorization') ?? '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';

  if (
    !serviceRoleKey ||
    (providedServiceKey !== serviceRoleKey && bearerToken !== serviceRoleKey)
  ) {
    return Response.json({ ok: false, error: 'Unauthorized edge caller.' }, { status: 401 });
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const secretKey = (Deno.env.get('TWELVE_DATA_API_KEY') ?? '').trim();
  const runtimeTestKey =
    typeof body.overrideApiKey === 'string' && body.overrideApiKey.trim()
      ? body.overrideApiKey.trim()
      : '';
  const apiKey = runtimeTestKey || secretKey;

  if (!apiKey) {
    return Response.json(
      {
        ok: false,
        code: 'MISSING_EDGE_SECRET',
        edgeSecretConfigured: false,
        error: 'TWELVE_DATA_API_KEY is not set in Supabase Edge Function Secrets.',
      },
      { status: 503 }
    );
  }

  const action = body.action === 'usage' ? 'usage' : body.action === 'time_series' ? 'time_series' : null;
  if (!action) {
    return Response.json({ ok: false, error: 'Unsupported action.' }, { status: 400 });
  }

  try {
    if (action === 'usage') {
      const res = await fetch(`https://api.twelvedata.com/api_usage?apikey=${encodeURIComponent(apiKey)}`);
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data.status === 'error') {
        return Response.json(
          {
            ok: false,
            edgeSecretConfigured: Boolean(secretKey),
            code: data.code ?? res.status,
            error: String(data.message ?? `Twelve Data error (${res.status})`),
          },
          { status: res.ok ? 400 : res.status }
        );
      }

      return Response.json({
        ok: true,
        edgeSecretConfigured: Boolean(secretKey),
        usage: {
          plan: typeof data.plan === 'string' ? data.plan : null,
          dailyUsage: typeof data.daily_usage === 'number' ? data.daily_usage : null,
          planDailyLimit: typeof data.plan_daily_limit === 'number' ? data.plan_daily_limit : null,
          minutelyUsage: typeof data.minutely_usage === 'number' ? data.minutely_usage : null,
          planMinutelyLimit: typeof data.plan_minutely_limit === 'number' ? data.plan_minutely_limit : null,
        },
      });
    }

    const interval = body.interval === '4h' ? '4h' : '1h';
    const rawSize = typeof body.outputsize === 'number' ? body.outputsize : 40;
    const outputsize = Math.min(Math.max(Math.round(rawSize), 10), 120);
    const symbol = 'XAU/USD';

    const url =
      `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}` +
      `&interval=${encodeURIComponent(interval)}` +
      `&outputsize=${outputsize}` +
      `&timezone=UTC&apikey=${encodeURIComponent(apiKey)}`;

    const res = await fetch(url);
    const data = (await res.json()) as Record<string, unknown>;

    if (!res.ok || data.status === 'error') {
      return Response.json(
        {
          ok: false,
          edgeSecretConfigured: Boolean(secretKey),
          code: data.code ?? res.status,
          error: String(data.message ?? `Twelve Data time_series error (${res.status})`),
        },
        { status: res.ok ? 400 : res.status }
      );
    }

    return Response.json({
      ok: true,
      edgeSecretConfigured: Boolean(secretKey),
      meta: data.meta ?? null,
      values: Array.isArray(data.values) ? data.values : [],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Edge proxy network error.';
    return Response.json(
      { ok: false, edgeSecretConfigured: Boolean(secretKey), error: msg },
      { status: 502 }
    );
  }
});
