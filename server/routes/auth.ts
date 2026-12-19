import { Router, type Response } from 'express';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  clearAuthCookies,
  createAnonClient,
  createServiceClient,
  createUserClient,
  getSupabaseConfigStatus,
  requireOwnerAuth,
  setAuthCookies,
  verifySingleOwner,
  type AuthenticatedRequest,
} from '../supabase.ts';

export const authRouter = Router();

function buildClientSupabaseConfig(accessToken: string, refreshToken?: string | null) {
  return {
    supabaseUrl: process.env.SUPABASE_URL?.trim() ?? '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY?.trim() ?? '',
    supabaseSession: {
      access_token: accessToken,
      refresh_token: refreshToken ?? '',
    },
  };
}

function isValidEmail(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) && value.length <= 254;
}

async function ensureOwnerPreferences(
  userId: string,
  db: ReturnType<typeof createUserClient>
) {
  const { data: existing } = await db
    .from('owner_preferences')
    .select('*')
    .eq('owner_id', userId)
    .maybeSingle();

  if (existing) {
    return existing;
  }

  const { data: created } = await db
    .from('owner_preferences')
    .insert({
      owner_id: userId,
      language: 'ar',
      assistant_name: 'J.A.R.V.I.S.',
      response_style: 'concise_executive',
      timezone: 'Asia/Riyadh',
    })
    .select('*')
    .maybeSingle();

  return (
    created ?? {
      owner_id: userId,
      language: 'ar',
      assistant_name: 'J.A.R.V.I.S.',
      response_style: 'concise_executive',
      timezone: 'Asia/Riyadh',
    }
  );
}

authRouter.get('/session', async (req: AuthenticatedRequest, res: Response) => {
  const config = getSupabaseConfigStatus();
  if (!config.configured) {
    res.json({
      authenticated: false,
      configured: false,
      missingEnvVars: config.missingEnvVars,
    });
    return;
  }

  const accessCookie = req.cookies?.[ACCESS_COOKIE] as string | undefined;
  const refreshCookie = req.cookies?.[REFRESH_COOKIE] as string | undefined;

  if (!accessCookie && !refreshCookie) {
    res.json({ authenticated: false, configured: true });
    return;
  }

  try {
    const anon = createAnonClient();
    let activeToken = accessCookie;
    let user = null;

    if (activeToken) {
      const { data, error } = await anon.auth.getUser(activeToken);
      if (!error && data.user) {
        user = data.user;
      }
    }

    if (!user && refreshCookie) {
      const { data: refreshed, error: refreshErr } = await anon.auth.refreshSession({
        refresh_token: refreshCookie,
      });
      if (!refreshErr && refreshed.session && refreshed.user) {
        activeToken = refreshed.session.access_token;
        user = refreshed.user;
        setAuthCookies(res, refreshed.session.access_token, refreshed.session.refresh_token);
      }
    }

    if (!user || !activeToken) {
      clearAuthCookies(res);
      res.json({ authenticated: false, configured: true });
      return;
    }

    const userClient = createUserClient(activeToken);
    const ownerCheck = await verifySingleOwner(user, userClient);
    if (!ownerCheck.allowed) {
      clearAuthCookies(res);
      res.status(403).json({
        authenticated: false,
        configured: true,
        error: ownerCheck.reason,
      });
      return;
    }

    const preferences = await ensureOwnerPreferences(user.id, userClient);
    res.json({
      authenticated: true,
      configured: true,
      user: {
        id: user.id,
        email: user.email ?? '',
      },
      preferences,
      ...buildClientSupabaseConfig(activeToken, refreshCookie),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to verify session.';
    res.status(500).json({ authenticated: false, configured: true, error: message });
  }
});

authRouter.post('/signin', async (req, res) => {
  const config = getSupabaseConfigStatus();
  if (!config.configured) {
    res.status(503).json({
      error: 'External Supabase is not configured on the server.',
      missingEnvVars: config.missingEnvVars,
    });
    return;
  }

  const { email, password } = (req.body ?? {}) as { email?: unknown; password?: unknown };
  if (!isValidEmail(email) || typeof password !== 'string' || password.length < 6 || password.length > 256) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }

  try {
    const anon = createAnonClient();
    const { data, error } = await anon.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error || !data.session || !data.user) {
      res.status(401).json({ error: error?.message ?? 'Invalid credentials.' });
      return;
    }

    const userClient = createUserClient(data.session.access_token);
    const ownerCheck = await verifySingleOwner(data.user, userClient);
    if (!ownerCheck.allowed) {
      res.status(403).json({ error: ownerCheck.reason ?? 'Owner verification failed.' });
      return;
    }

    setAuthCookies(res, data.session.access_token, data.session.refresh_token);
    const preferences = await ensureOwnerPreferences(data.user.id, userClient);

    res.json({
      authenticated: true,
      user: { id: data.user.id, email: data.user.email ?? '' },
      preferences,
      ...buildClientSupabaseConfig(data.session.access_token, data.session.refresh_token),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sign-in failed.';
    res.status(500).json({ error: message });
  }
});

authRouter.post('/signup', async (req, res) => {
  const config = getSupabaseConfigStatus();
  if (!config.configured) {
    res.status(503).json({
      error: 'External Supabase is not configured on the server.',
      missingEnvVars: config.missingEnvVars,
    });
    return;
  }

  const { email, password } = (req.body ?? {}) as { email?: unknown; password?: unknown };
  if (!isValidEmail(email) || typeof password !== 'string' || password.length < 8 || password.length > 256) {
    res.status(400).json({ error: 'Valid email and password (minimum 8 characters) are required.' });
    return;
  }

  const normalizedEmail = email.trim().toLowerCase();
  const restrictedEmail = process.env.JARVIS_OWNER_EMAIL?.trim().toLowerCase();
  if (restrictedEmail && normalizedEmail !== restrictedEmail) {
    res.status(403).json({
      error: 'Registration blocked: this private J.A.R.V.I.S. instance is locked to the configured owner email.',
    });
    return;
  }

  try {
    const serviceClient = createServiceClient();
    if (serviceClient) {
      const { data: lockRow } = await serviceClient
        .from('system_owner_lock')
        .select('owner_email')
        .eq('id', 1)
        .maybeSingle();

      if (lockRow && lockRow.owner_email.toLowerCase() !== normalizedEmail) {
        res.status(403).json({
          error: 'Registration blocked: an owner account is already locked to this J.A.R.V.I.S. instance.',
        });
        return;
      }
    }

    const anon = createAnonClient();
    const { data, error } = await anon.auth.signUp({
      email: normalizedEmail,
      password,
    });

    if (error || !data.user) {
      res.status(400).json({ error: error?.message ?? 'Account registration failed.' });
      return;
    }

    if (!data.session) {
      res.status(202).json({
        authenticated: false,
        emailConfirmationRequired: true,
        message: 'Owner account created. Please confirm your email in Supabase / inbox, then sign in.',
      });
      return;
    }

    const userClient = createUserClient(data.session.access_token);
    const ownerCheck = await verifySingleOwner(data.user, userClient);
    if (!ownerCheck.allowed) {
      res.status(403).json({ error: ownerCheck.reason ?? 'Owner verification failed.' });
      return;
    }

    setAuthCookies(res, data.session.access_token, data.session.refresh_token);
    const preferences = await ensureOwnerPreferences(data.user.id, userClient);

    res.status(201).json({
      authenticated: true,
      user: { id: data.user.id, email: data.user.email ?? '' },
      preferences,
      ...buildClientSupabaseConfig(data.session.access_token, data.session.refresh_token),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Account registration failed.';
    res.status(500).json({ error: message });
  }
});

authRouter.post('/signout', requireOwnerAuth, async (_req: AuthenticatedRequest, res: Response) => {
  clearAuthCookies(res);
  res.json({ ok: true });
});

authRouter.post('/clear-cookie', (_req, res) => {
  clearAuthCookies(res);
  res.json({ ok: true });
});
