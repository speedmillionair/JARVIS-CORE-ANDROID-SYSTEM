-- J.A.R.V.I.S. — Autonomous Personal AI Operating System
-- Complete 6-Stage PostgreSQL Schema with Row Level Security (RLS)
-- Run this script once in your External Supabase Project -> SQL Editor.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Single-Owner Lock (ensures only one owner account can operate this instance)
CREATE TABLE IF NOT EXISTS public.system_owner_lock (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  owner_email text NOT NULL,
  locked_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.system_owner_lock ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owner_lock_read_own" ON public.system_owner_lock;
CREATE POLICY "owner_lock_read_own"
  ON public.system_owner_lock FOR SELECT
  USING (auth.uid() = owner_user_id);

-- 2. Owner Preferences
CREATE TABLE IF NOT EXISTS public.owner_preferences (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  language text NOT NULL DEFAULT 'ar' CHECK (language IN ('ar', 'en')),
  assistant_name text NOT NULL DEFAULT 'J.A.R.V.I.S.',
  response_style text NOT NULL DEFAULT 'concise_executive',
  timezone text NOT NULL DEFAULT 'Asia/Riyadh',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.owner_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owner_preferences_rw" ON public.owner_preferences;
CREATE POLICY "owner_preferences_rw"
  ON public.owner_preferences FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 3. Conversations & Messages
CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New Command Thread',
  language text NOT NULL DEFAULT 'ar' CHECK (language IN ('ar', 'en')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "conversations_rw" ON public.conversations;
CREATE POLICY "conversations_rw"
  ON public.conversations FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  tool_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
  ON public.messages(conversation_id, created_at ASC);

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "messages_rw" ON public.messages;
CREATE POLICY "messages_rw"
  ON public.messages FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 4. Long-Term Memory Vault
CREATE TABLE IF NOT EXISTS public.memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category text NOT NULL DEFAULT 'fact' CHECK (category IN ('preference', 'fact', 'project_context', 'contact', 'instruction')),
  memory_key text NOT NULL,
  content text NOT NULL,
  importance integer NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  active boolean NOT NULL DEFAULT true,
  source_conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memories_owner_active
  ON public.memories(owner_id, active, importance DESC);

ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "memories_rw" ON public.memories;
CREATE POLICY "memories_rw"
  ON public.memories FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 5. Projects & Autonomous Tasks
CREATE TABLE IF NOT EXISTS public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'archived')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "projects_rw" ON public.projects;
CREATE POLICY "projects_rw"
  ON public.projects FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE TABLE IF NOT EXISTS public.tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  title text NOT NULL,
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  due_at timestamptz,
  origin text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'autonomous')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tasks_owner_status
  ON public.tasks(owner_id, status, created_at DESC);

ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tasks_rw" ON public.tasks;
CREATE POLICY "tasks_rw"
  ON public.tasks FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 6. High-Risk Tool Approval Queue
CREATE TABLE IF NOT EXISTS public.tool_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  action_type text NOT NULL,
  risk_level text NOT NULL CHECK (risk_level IN ('financial', 'destructive', 'sensitive_comm', 'publishing')),
  title text NOT NULL,
  summary text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

ALTER TABLE public.tool_approvals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tool_approvals_rw" ON public.tool_approvals;
CREATE POLICY "tool_approvals_rw"
  ON public.tool_approvals FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 7. Immutable Activity & Execution Logs
CREATE TABLE IF NOT EXISTS public.execution_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  tool_name text NOT NULL,
  action_summary text NOT NULL,
  status text NOT NULL CHECK (status IN ('success', 'failed', 'awaiting_approval', 'rejected')),
  input_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_execution_logs_owner_created
  ON public.execution_logs(owner_id, created_at DESC);

ALTER TABLE public.execution_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "execution_logs_rw" ON public.execution_logs;
CREATE POLICY "execution_logs_rw"
  ON public.execution_logs FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 8. Stage 5 Ready: Provider-Independent SIP Call Sessions (Compatible with +966 E.164)
CREATE TABLE IF NOT EXISTS public.call_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'generic_sip',
  provider_call_id text,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  from_number text NOT NULL,
  to_number text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  transcript jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary text,
  linked_task_id uuid REFERENCES public.tasks(id) ON DELETE SET NULL,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.call_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "call_sessions_rw" ON public.call_sessions;
CREATE POLICY "call_sessions_rw"
  ON public.call_sessions FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 9. Stage 6 Ready: Background Scheduled Automation
CREATE TABLE IF NOT EXISTS public.scheduled_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  cron_expression text NOT NULL,
  prompt_instruction text NOT NULL,
  risk_tier text NOT NULL DEFAULT 'low_risk' CHECK (risk_tier IN ('low_risk', 'approval_required')),
  enabled boolean NOT NULL DEFAULT false,
  last_run_at timestamptz,
  next_run_at timestamptz,
  last_status text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.scheduled_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "scheduled_jobs_rw" ON public.scheduled_jobs;
CREATE POLICY "scheduled_jobs_rw"
  ON public.scheduled_jobs FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- Incremental upgrade for existing installations: allow 'failed' status in tasks
ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_status_check;
ALTER TABLE public.tasks
  ADD CONSTRAINT tasks_status_check
  CHECK (status IN ('pending', 'in_progress', 'awaiting_approval', 'completed', 'failed', 'cancelled'));

-- 10. Demo Trading Engine (DRY_RUN_ONLY — zero real trading, strict RLS & owner isolation)
-- Mirrors supabase/migrations/demo_trading_engine.sql
CREATE TABLE IF NOT EXISTS public.demo_portfolios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT 'Main Demo Portfolio',
  is_test boolean NOT NULL DEFAULT false,
  auto_execute_from_fomo boolean NOT NULL DEFAULT false,
  starting_balance_usd numeric(20, 4) NOT NULL DEFAULT 10000.0000 CHECK (starting_balance_usd > 0),
  available_cash_usd numeric(20, 4) NOT NULL DEFAULT 10000.0000 CHECK (available_cash_usd >= 0),
  daily_realized_pnl_usd numeric(20, 4) NOT NULL DEFAULT 0.0000,
  daily_pnl_date date NOT NULL DEFAULT CURRENT_DATE,
  max_risk_per_trade_pct numeric(8, 4) NOT NULL DEFAULT 2.0000 CHECK (max_risk_per_trade_pct > 0 AND max_risk_per_trade_pct <= 100),
  max_position_usd numeric(20, 4) NOT NULL DEFAULT 500.0000 CHECK (max_position_usd > 0),
  max_open_positions integer NOT NULL DEFAULT 5 CHECK (max_open_positions BETWEEN 1 AND 50),
  max_daily_loss_pct numeric(8, 4) NOT NULL DEFAULT 5.0000 CHECK (max_daily_loss_pct > 0 AND max_daily_loss_pct <= 100),
  fee_bps integer NOT NULL DEFAULT 10 CHECK (fee_bps BETWEEN 0 AND 500),
  slippage_bps integer NOT NULL DEFAULT 15 CHECK (slippage_bps BETWEEN 0 AND 500),
  default_sl_pct numeric(8, 4) NOT NULL DEFAULT 5.0000 CHECK (default_sl_pct > 0 AND default_sl_pct < 100),
  default_tp_pct numeric(8, 4) NOT NULL DEFAULT 10.0000 CHECK (default_tp_pct > 0 AND default_tp_pct <= 1000),
  cooldown_seconds integer NOT NULL DEFAULT 60 CHECK (cooldown_seconds >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, is_test)
);

ALTER TABLE public.demo_portfolios ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "demo_portfolios_rw" ON public.demo_portfolios;
CREATE POLICY "demo_portfolios_rw"
  ON public.demo_portfolios FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE TABLE IF NOT EXISTS public.demo_positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL REFERENCES public.demo_portfolios(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  base_asset text NOT NULL,
  network text,
  contract_address text,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  initial_qty numeric(28, 10) NOT NULL CHECK (initial_qty > 0),
  remaining_qty numeric(28, 10) NOT NULL CHECK (remaining_qty >= 0),
  entry_price_usd numeric(28, 10) NOT NULL CHECK (entry_price_usd > 0),
  entry_notional_usd numeric(20, 4) NOT NULL CHECK (entry_notional_usd > 0),
  entry_fee_usd numeric(20, 4) NOT NULL DEFAULT 0.0000 CHECK (entry_fee_usd >= 0),
  entry_slippage_bps integer NOT NULL DEFAULT 0,
  stop_loss_price numeric(28, 10) CHECK (stop_loss_price IS NULL OR stop_loss_price > 0),
  take_profit_price numeric(28, 10) CHECK (take_profit_price IS NULL OR take_profit_price > 0),
  last_price_usd numeric(28, 10),
  last_price_at timestamptz,
  unrealized_pnl_usd numeric(20, 4) NOT NULL DEFAULT 0.0000,
  realized_pnl_usd numeric(20, 4) NOT NULL DEFAULT 0.0000,
  total_fees_usd numeric(20, 4) NOT NULL DEFAULT 0.0000,
  close_reason text CHECK (close_reason IS NULL OR close_reason IN ('SIGNAL_SELL', 'STOP_LOSS', 'TAKE_PROFIT', 'MANUAL_CLOSE')),
  source_trader text,
  source_dedup_key text,
  order_idempotency_key text NOT NULL,
  is_test boolean NOT NULL DEFAULT false,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, order_idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_demo_positions_owner_status
  ON public.demo_positions(owner_id, is_test, status, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_demo_positions_symbol_status
  ON public.demo_positions(owner_id, portfolio_id, symbol, status, opened_at ASC);

ALTER TABLE public.demo_positions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "demo_positions_rw" ON public.demo_positions;
CREATE POLICY "demo_positions_rw"
  ON public.demo_positions FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE TABLE IF NOT EXISTS public.demo_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL REFERENCES public.demo_portfolios(id) ON DELETE CASCADE,
  position_id uuid REFERENCES public.demo_positions(id) ON DELETE SET NULL,
  symbol text NOT NULL,
  side text NOT NULL CHECK (side IN ('BUY', 'SELL')),
  exit_scope text CHECK (exit_scope IS NULL OR exit_scope IN ('FULL', 'PARTIAL_PERCENT', 'PARTIAL_QTY', 'PARTIAL_USD', 'UNKNOWN')),
  requested_usd numeric(20, 4),
  requested_qty numeric(28, 10),
  executed_qty numeric(28, 10) NOT NULL DEFAULT 0,
  quoted_price_usd numeric(28, 10),
  executed_price_usd numeric(28, 10),
  fee_usd numeric(20, 4) NOT NULL DEFAULT 0.0000,
  slippage_bps integer NOT NULL DEFAULT 0,
  realized_pnl_usd numeric(20, 4) NOT NULL DEFAULT 0.0000,
  status text NOT NULL CHECK (status IN ('FILLED', 'BLOCKED', 'REJECTED')),
  blocked_reason text,
  price_source text,
  source_dedup_key text,
  order_idempotency_key text NOT NULL,
  raw_log_id text,
  parsed_log_id text,
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, order_idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_demo_orders_owner_created
  ON public.demo_orders(owner_id, is_test, created_at DESC);

ALTER TABLE public.demo_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "demo_orders_rw" ON public.demo_orders;
CREATE POLICY "demo_orders_rw"
  ON public.demo_orders FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- Atomic RPC functions are defined in full inside supabase/migrations/demo_trading_engine.sql.
-- Run supabase/migrations/demo_trading_engine.sql once in Supabase SQL Editor to install tables, RLS, and locked RPCs.


