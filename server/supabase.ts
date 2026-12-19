import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Request, Response, NextFunction } from 'express';

export const ACCESS_COOKIE = 'jarvis_sb_access';
export const REFRESH_COOKIE = 'jarvis_sb_refresh';

export interface SupabaseConfigStatus {
  configured: boolean;
  serviceRoleConfigured: boolean;
  missingEnvVars: string[];
}

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const missing: string[] = [];
  if (!process.env.SUPABASE_URL?.trim()) missing.push('SUPABASE_URL');
  if (!process.env.SUPABASE_ANON_KEY?.trim()) missing.push('SUPABASE_ANON_KEY');
  return {
    configured: missing.length === 0,
    serviceRoleConfigured: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
    missingEnvVars: missing,
  };
}

export function createAnonClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) {
    throw new Error('Supabase environment variables are not configured on the server.');
  }
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createUserClient(accessToken: string): SupabaseClient {
  const url = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) {
    throw new Error('Supabase environment variables are not configured on the server.');
  }
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}

export function createServiceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) {
    return null;
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function setAuthCookies(res: Response, accessToken: string, refreshToken: string): void {
  const cookieOpts = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    partitioned: true,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
  res.cookie(ACCESS_COOKIE, accessToken, cookieOpts);
  res.cookie(REFRESH_COOKIE, refreshToken, cookieOpts);
}

export function clearAuthCookies(res: Response): void {
  const clearOpts = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    partitioned: true,
    path: '/',
  };
  res.clearCookie(ACCESS_COOKIE, clearOpts);
  res.clearCookie(REFRESH_COOKIE, clearOpts);
}

export interface OwnerVerificationResult {
  allowed: boolean;
  reason?: string;
}

export async function verifySingleOwner(
  user: User,
  userClient: SupabaseClient
): Promise<OwnerVerificationResult> {
  const restrictedEmail = process.env.JARVIS_OWNER_EMAIL?.trim().toLowerCase();
  const userEmail = user.email?.trim().toLowerCase() ?? '';

  if (restrictedEmail && userEmail !== restrictedEmail) {
    return {
      allowed: false,
      reason: 'Access denied: this private J.A.R.V.I.S. instance is restricted to its authorized owner.',
    };
  }

  const serviceClient = createServiceClient();
  const dbForLock = serviceClient ?? userClient;

  const { data: lockRow, error: lockReadError } = await dbForLock
    .from('system_owner_lock')
    .select('owner_user_id, owner_email')
    .eq('id', 1)
    .maybeSingle();

  if (lockReadError) {
    // If table doesn't exist yet or RLS blocks non-owner read when service role isn't present
    if (lockReadError.code === '42P01') {
      return {
        allowed: false,
        reason: 'Database schema is not initialized yet. Run supabase/schema.sql in your Supabase SQL Editor.',
      };
    }
    // If RLS prevents reading another user's lock row, check if we have service role
    if (!serviceClient) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'Unable to verify single-owner lock.' };
  }

  if (!lockRow) {
    if (serviceClient) {
      await serviceClient.from('system_owner_lock').upsert({
        id: 1,
        owner_user_id: user.id,
        owner_email: userEmail || user.id,
      });
    }
    return { allowed: true };
  }

  if (lockRow.owner_user_id !== user.id) {
    return {
      allowed: false,
      reason: 'Access denied: this private J.A.R.V.I.S. instance is locked to another owner account.',
    };
  }

  return { allowed: true };
}

export interface AuthenticatedRequest extends Request {
  user?: User;
  accessToken?: string;
  db?: SupabaseClient;
}

export function verifyCsrfOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host;
  const hasRequestedWith = req.headers['x-requested-with'] === 'XMLHttpRequest';

  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host || hasRequestedWith) {
        next();
        return;
      }
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    } catch {
      res.status(403).json({ error: 'Malformed origin header.' });
      return;
    }
  }

  if (hasRequestedWith) {
    next();
    return;
  }

  res.status(403).json({ error: 'CSRF validation failed.' });
}

export async function requireOwnerAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const status = getSupabaseConfigStatus();
  if (!status.configured) {
    res.status(503).json({
      error: 'External Supabase is not configured on the server.',
      missingEnvVars: status.missingEnvVars,
    });
    return;
  }

  const accessCookie = req.cookies?.[ACCESS_COOKIE] as string | undefined;
  const refreshCookie = req.cookies?.[REFRESH_COOKIE] as string | undefined;

  if (!accessCookie && !refreshCookie) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const anon = createAnonClient();
    let activeToken = accessCookie;
    let user: User | null = null;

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
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }

    const userClient = createUserClient(activeToken);
    const ownerCheck = await verifySingleOwner(user, userClient);
    if (!ownerCheck.allowed) {
      clearAuthCookies(res);
      res.status(403).json({ error: ownerCheck.reason ?? 'Owner verification failed.' });
      return;
    }

    req.user = user;
    req.accessToken = activeToken;
    req.db = userClient;
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Authentication verification error.';
    res.status(500).json({ error: message });
  }
}
