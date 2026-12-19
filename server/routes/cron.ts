import { Router } from 'express';
import { createServiceClient } from '../supabase.ts';
import {
  runDailyHealthCheck,
  runDueScheduledJobs,
  verifyCronSecret,
} from '../scheduler/jobRunner.ts';

import { runDailyGoldMarketReport } from '../monitors/goldReporting.ts';

export const cronRouter = Router();

cronRouter.post('/run-due-jobs', async (req, res) => {
  const auth = verifyCronSecret(
    req.header('x-cron-secret'),
    req.header('authorization')
  );

  if (!auth.configured) {
    res.status(503).json({
      error: 'CRON_WEBHOOK_SECRET is not configured on the server.',
    });
    return;
  }

  if (!auth.valid) {
    res.status(401).json({ error: 'Invalid cron secret.' });
    return;
  }

  const serviceClient = createServiceClient();
  if (!serviceClient) {
    res.status(503).json({
      error: 'SUPABASE_SERVICE_ROLE_KEY is required to run background jobs.',
    });
    return;
  }

  try {
    const outcome = await runDueScheduledJobs(serviceClient);
    res.json({ ok: true, ...outcome });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cron runner error.';
    res.status(500).json({ error: message });
  }
});

cronRouter.post('/run-gold-monitor', async (req, res) => {
  const auth = verifyCronSecret(
    req.header('x-cron-secret'),
    req.header('authorization')
  );

  if (!auth.configured) {
    res.status(503).json({
      error: 'CRON_WEBHOOK_SECRET is not configured on the server.',
    });
    return;
  }

  if (!auth.valid) {
    res.status(401).json({ error: 'Invalid cron secret.' });
    return;
  }

  const serviceClient = createServiceClient();
  if (!serviceClient) {
    res.status(503).json({
      error: 'SUPABASE_SERVICE_ROLE_KEY is required to run background jobs.',
    });
    return;
  }

  try {
    const outcome = await runDueScheduledJobs(serviceClient);
    res.json({ ok: true, ...outcome });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gold monitor cron runner error.';
    res.status(500).json({ error: message });
  }
});

cronRouter.post('/daily-health', async (req, res) => {
  const auth = verifyCronSecret(
    req.header('x-cron-secret'),
    req.header('authorization')
  );

  if (!auth.configured) {
    res.status(503).json({
      error: 'CRON_WEBHOOK_SECRET is not configured on the server.',
    });
    return;
  }

  if (!auth.valid) {
    res.status(401).json({ error: 'Invalid cron secret.' });
    return;
  }

  const serviceClient = createServiceClient();
  if (!serviceClient) {
    res.status(503).json({
      error: 'SUPABASE_SERVICE_ROLE_KEY is required for health checks.',
    });
    return;
  }

  try {
    const result = await runDailyHealthCheck(serviceClient, {
      force: Boolean(req.body?.force),
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Daily health check failed.';
    res.status(500).json({ error: message });
  }
});

cronRouter.post('/daily-gold-report', async (req, res) => {
  const auth = verifyCronSecret(
    req.header('x-cron-secret'),
    req.header('authorization')
  );

  if (!auth.configured) {
    res.status(503).json({
      error: 'CRON_WEBHOOK_SECRET is not configured on the server.',
    });
    return;
  }

  if (!auth.valid) {
    res.status(401).json({ error: 'Invalid cron secret.' });
    return;
  }

  const serviceClient = createServiceClient();
  if (!serviceClient) {
    res.status(503).json({
      error: 'SUPABASE_SERVICE_ROLE_KEY is required for daily gold report.',
    });
    return;
  }

  try {
    const { data: lockRow } = await serviceClient
      .from('system_owner_lock')
      .select('owner_user_id')
      .eq('id', 1)
      .maybeSingle();

    if (!lockRow?.owner_user_id) {
      res.status(409).json({ error: 'Owner account not initialized in system_owner_lock.' });
      return;
    }

    const ownerId = String(lockRow.owner_user_id);
    const { data: prefs } = await serviceClient
      .from('owner_preferences')
      .select('language')
      .eq('owner_id', ownerId)
      .maybeSingle();

    const uiLanguage = prefs?.language === 'en' ? 'en' : 'ar';
    const report = await runDailyGoldMarketReport(serviceClient, ownerId, {
      uiLanguage,
      force: Boolean(req.body?.force),
      isTest: Boolean(req.body?.isTest),
    });
    res.json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Daily gold report failed.';
    res.status(500).json({ error: message });
  }
});

