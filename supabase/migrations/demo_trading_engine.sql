-- J.A.R.V.I.S. — Demo Trading Engine (DRY_RUN_ONLY)
-- Final hardened, idempotent migration for External Supabase -> SQL Editor
-- Zero real trading, zero broker keys, strict owner isolation, read-only client RLS,
-- composite is_test integrity, and atomic advisory+row-locked service_role RPCs.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Virtual Demo Portfolios (strictly separated by owner_id and is_test)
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
  UNIQUE (owner_id, is_test),
  UNIQUE (id, owner_id, is_test)
);

-- Ensure composite unique key exists even if table was created earlier
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'demo_portfolios_id_owner_is_test_key'
      AND conrelid = 'public.demo_portfolios'::regclass
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint c
      JOIN pg_attribute a1 ON a1.attrelid = c.conrelid AND a1.attnum = c.conkey[1]
      JOIN pg_attribute a2 ON a2.attrelid = c.conrelid AND a2.attnum = c.conkey[2]
      JOIN pg_attribute a3 ON a3.attrelid = c.conrelid AND a3.attnum = c.conkey[3]
      WHERE c.conrelid = 'public.demo_portfolios'::regclass
        AND c.contype = 'u'
        AND array_length(c.conkey, 1) = 3
        AND a1.attname = 'id'
        AND a2.attname = 'owner_id'
        AND a3.attname = 'is_test'
    ) THEN
      ALTER TABLE public.demo_portfolios
        ADD CONSTRAINT demo_portfolios_id_owner_is_test_key UNIQUE (id, owner_id, is_test);
    END IF;
  END IF;
END;
$$;

ALTER TABLE public.demo_portfolios ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.demo_portfolios FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.demo_portfolios TO authenticated;
GRANT ALL ON TABLE public.demo_portfolios TO service_role;

DROP POLICY IF EXISTS "demo_portfolios_rw" ON public.demo_portfolios;
DROP POLICY IF EXISTS "demo_portfolios_select" ON public.demo_portfolios;
CREATE POLICY "demo_portfolios_select"
  ON public.demo_portfolios FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

-- 2. Virtual Demo Positions
CREATE TABLE IF NOT EXISTS public.demo_positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL,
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
  UNIQUE (owner_id, order_idempotency_key),
  CONSTRAINT demo_positions_portfolio_owner_is_test_fkey
    FOREIGN KEY (portfolio_id, owner_id, is_test)
    REFERENCES public.demo_portfolios(id, owner_id, is_test)
    ON DELETE CASCADE
);

-- Ensure composite FK exists even if table was created earlier without it
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'demo_positions_portfolio_owner_is_test_fkey'
      AND conrelid = 'public.demo_positions'::regclass
  ) THEN
    ALTER TABLE public.demo_positions
      ADD CONSTRAINT demo_positions_portfolio_owner_is_test_fkey
      FOREIGN KEY (portfolio_id, owner_id, is_test)
      REFERENCES public.demo_portfolios(id, owner_id, is_test)
      ON DELETE CASCADE;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_demo_positions_owner_status
  ON public.demo_positions(owner_id, is_test, status, opened_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_positions_symbol_status
  ON public.demo_positions(owner_id, portfolio_id, symbol, status, opened_at ASC);

ALTER TABLE public.demo_positions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.demo_positions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.demo_positions TO authenticated;
GRANT ALL ON TABLE public.demo_positions TO service_role;

DROP POLICY IF EXISTS "demo_positions_rw" ON public.demo_positions;
DROP POLICY IF EXISTS "demo_positions_select" ON public.demo_positions;
CREATE POLICY "demo_positions_select"
  ON public.demo_positions FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

-- 3. Virtual Demo Orders (Immutable Audit Ledger for Clients + Strict Idempotency)
CREATE TABLE IF NOT EXISTS public.demo_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL,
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
  UNIQUE (owner_id, order_idempotency_key),
  CONSTRAINT demo_orders_portfolio_owner_is_test_fkey
    FOREIGN KEY (portfolio_id, owner_id, is_test)
    REFERENCES public.demo_portfolios(id, owner_id, is_test)
    ON DELETE CASCADE
);

-- Ensure composite FK exists even if table was created earlier without it
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'demo_orders_portfolio_owner_is_test_fkey'
      AND conrelid = 'public.demo_orders'::regclass
  ) THEN
    ALTER TABLE public.demo_orders
      ADD CONSTRAINT demo_orders_portfolio_owner_is_test_fkey
      FOREIGN KEY (portfolio_id, owner_id, is_test)
      REFERENCES public.demo_portfolios(id, owner_id, is_test)
      ON DELETE CASCADE;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_demo_orders_owner_created
  ON public.demo_orders(owner_id, is_test, created_at DESC);

ALTER TABLE public.demo_orders ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.demo_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.demo_orders TO authenticated;
GRANT ALL ON TABLE public.demo_orders TO service_role;

DROP POLICY IF EXISTS "demo_orders_rw" ON public.demo_orders;
DROP POLICY IF EXISTS "demo_orders_select" ON public.demo_orders;
CREATE POLICY "demo_orders_select"
  ON public.demo_orders FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

-- 4. Helper: verify caller is trusted backend service_role or matching owner (fails closed)
CREATE OR REPLACE FUNCTION public.demo_assert_owner(p_owner_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden: owner_id is required for demo trading operation.';
  END IF;

  IF coalesce(
       nullif(auth.role(), ''),
       nullif(current_setting('request.jwt.claim.role', true), ''),
       ''
     ) <> 'service_role' THEN
    IF auth.uid() IS NULL OR auth.uid() <> p_owner_id THEN
      RAISE EXCEPTION 'Forbidden: owner mismatch for demo trading operation.';
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.demo_assert_owner(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.demo_assert_owner(uuid) TO service_role;

-- 5. Atomic BUY RPC (service_role only, SECURITY INVOKER, advisory lock + row lock + idempotency + risk limits)
CREATE OR REPLACE FUNCTION public.demo_execute_buy_atomic(
  p_owner_id uuid,
  p_is_test boolean,
  p_symbol text,
  p_base_asset text,
  p_network text,
  p_contract_address text,
  p_requested_usd numeric,
  p_quoted_price_usd numeric,
  p_price_source text,
  p_source_trader text,
  p_source_dedup_key text,
  p_order_idempotency_key text,
  p_raw_log_id text DEFAULT NULL,
  p_parsed_log_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_portfolio public.demo_portfolios%ROWTYPE;
  v_existing_order public.demo_orders%ROWTYPE;
  v_open_count integer;
  v_last_buy_at timestamptz;
  v_executed_price numeric(28, 10);
  v_fee_usd numeric(20, 4);
  v_total_cost numeric(20, 4);
  v_qty numeric(28, 10);
  v_sl_price numeric(28, 10);
  v_tp_price numeric(28, 10);
  v_max_risk_usd numeric(20, 4);
  v_daily_loss_limit numeric(20, 4);
  v_pos_id uuid;
  v_order_id uuid;
  v_block_reason text;
BEGIN
  PERFORM public.demo_assert_owner(p_owner_id);

  IF p_is_test IS NULL THEN
    RAISE EXCEPTION 'Invalid input: p_is_test is required.';
  END IF;
  IF p_symbol IS NULL OR btrim(p_symbol) = '' THEN
    RAISE EXCEPTION 'Invalid input: p_symbol is required.';
  END IF;
  IF p_base_asset IS NULL OR btrim(p_base_asset) = '' THEN
    RAISE EXCEPTION 'Invalid input: p_base_asset is required.';
  END IF;
  IF p_order_idempotency_key IS NULL OR btrim(p_order_idempotency_key) = '' THEN
    RAISE EXCEPTION 'Invalid input: p_order_idempotency_key is required.';
  END IF;

  -- Per-(owner, is_test) transactional advisory lock prevents concurrent double-spend & race conditions
  PERFORM pg_advisory_xact_lock(hashtext('jarvis_demo:' || p_owner_id::text || ':' || p_is_test::text));

  -- Ensure portfolio exists, then lock row FOR UPDATE
  INSERT INTO public.demo_portfolios (owner_id, label, is_test, auto_execute_from_fomo)
  VALUES (
    p_owner_id,
    CASE WHEN p_is_test THEN 'TEST Demo Portfolio (Isolated)' ELSE 'Main Demo Portfolio' END,
    p_is_test,
    false
  )
  ON CONFLICT (owner_id, is_test) DO NOTHING;

  SELECT * INTO v_portfolio
  FROM public.demo_portfolios
  WHERE owner_id = p_owner_id AND is_test = p_is_test
  FOR UPDATE;

  -- Reset daily PnL bucket if UTC date rolled over
  IF v_portfolio.daily_pnl_date <> CURRENT_DATE THEN
    UPDATE public.demo_portfolios
    SET daily_realized_pnl_usd = 0, daily_pnl_date = CURRENT_DATE, updated_at = now()
    WHERE id = v_portfolio.id;
    v_portfolio.daily_realized_pnl_usd := 0;
    v_portfolio.daily_pnl_date := CURRENT_DATE;
  END IF;

  -- Idempotency check
  SELECT * INTO v_existing_order
  FROM public.demo_orders
  WHERE owner_id = p_owner_id AND order_idempotency_key = p_order_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'BLOCKED',
      'duplicate', true,
      'blockedReason', 'Duplicate order blocked by order_idempotency_key.',
      'orderId', v_existing_order.id,
      'positionId', v_existing_order.position_id,
      'executedLiveOrder', false
    );
  END IF;

  -- Pre-trade risk & price checks
  IF p_quoted_price_usd IS NULL OR p_quoted_price_usd <= 0 THEN
    v_block_reason := 'PRICE_UNAVAILABLE: invalid or missing market price.';
  ELSIF p_requested_usd IS NULL OR p_requested_usd <= 0 THEN
    v_block_reason := 'INVALID_AMOUNT: requested USD must be positive.';
  ELSIF p_requested_usd > v_portfolio.max_position_usd THEN
    v_block_reason := format('RISK_MAX_POSITION: requested $%s exceeds max_position_usd ($%s).', p_requested_usd, v_portfolio.max_position_usd);
  END IF;

  IF v_block_reason IS NULL THEN
    v_max_risk_usd := round((v_portfolio.available_cash_usd * (v_portfolio.max_risk_per_trade_pct / 100.0))::numeric, 4);
    IF round((p_requested_usd * (v_portfolio.default_sl_pct / 100.0))::numeric, 4) > v_max_risk_usd THEN
      v_block_reason := format('RISK_PER_TRADE_EXCEEDED: stop-loss risk exceeds %s%% of available cash.', v_portfolio.max_risk_per_trade_pct);
    END IF;
  END IF;

  IF v_block_reason IS NULL THEN
    v_daily_loss_limit := round((v_portfolio.starting_balance_usd * (v_portfolio.max_daily_loss_pct / 100.0))::numeric, 4);
    IF v_portfolio.daily_realized_pnl_usd <= (-1 * v_daily_loss_limit) THEN
      v_block_reason := format('RISK_DAILY_LOSS_LIMIT: daily realized loss reached -%s%% limit.', v_portfolio.max_daily_loss_pct);
    END IF;
  END IF;

  IF v_block_reason IS NULL THEN
    SELECT count(*) INTO v_open_count
    FROM public.demo_positions
    WHERE owner_id = p_owner_id AND portfolio_id = v_portfolio.id AND status = 'OPEN';

    IF v_open_count >= v_portfolio.max_open_positions THEN
      v_block_reason := format('RISK_MAX_OPEN_POSITIONS: reached limit (%s).', v_portfolio.max_open_positions);
    END IF;
  END IF;

  IF v_block_reason IS NULL AND v_portfolio.cooldown_seconds > 0 THEN
    SELECT max(created_at) INTO v_last_buy_at
    FROM public.demo_orders
    WHERE owner_id = p_owner_id
      AND portfolio_id = v_portfolio.id
      AND symbol = upper(btrim(p_symbol))
      AND side = 'BUY'
      AND status = 'FILLED';

    IF v_last_buy_at IS NOT NULL AND EXTRACT(EPOCH FROM (now() - v_last_buy_at)) < v_portfolio.cooldown_seconds THEN
      v_block_reason := format('RISK_COOLDOWN: %s buy cooldown (%ss) active.', upper(btrim(p_symbol)), v_portfolio.cooldown_seconds);
    END IF;
  END IF;

  -- Pricing, slippage, fees, and cash verification
  v_executed_price := round((COALESCE(p_quoted_price_usd, 0) * (1.0 + v_portfolio.slippage_bps / 10000.0))::numeric, 10);
  v_fee_usd := round((COALESCE(p_requested_usd, 0) * (v_portfolio.fee_bps / 10000.0))::numeric, 4);
  v_total_cost := round((COALESCE(p_requested_usd, 0) + v_fee_usd)::numeric, 4);

  IF v_block_reason IS NULL AND v_total_cost > v_portfolio.available_cash_usd THEN
    v_block_reason := format('INSUFFICIENT_CASH: cost $%s exceeds available_cash_usd $%s.', v_total_cost, v_portfolio.available_cash_usd);
  END IF;

  IF v_block_reason IS NOT NULL THEN
    INSERT INTO public.demo_orders (
      owner_id, portfolio_id, symbol, side, requested_usd, quoted_price_usd,
      fee_usd, slippage_bps, status, blocked_reason, price_source,
      source_dedup_key, order_idempotency_key, raw_log_id, parsed_log_id, is_test
    ) VALUES (
      p_owner_id, v_portfolio.id, upper(btrim(p_symbol)), 'BUY', p_requested_usd, p_quoted_price_usd,
      0, v_portfolio.slippage_bps, 'BLOCKED', v_block_reason, p_price_source,
      p_source_dedup_key, p_order_idempotency_key, p_raw_log_id, p_parsed_log_id, p_is_test
    ) RETURNING id INTO v_order_id;

    RETURN jsonb_build_object(
      'status', 'BLOCKED',
      'duplicate', false,
      'blockedReason', v_block_reason,
      'orderId', v_order_id,
      'executedLiveOrder', false
    );
  END IF;

  v_qty := round((p_requested_usd / v_executed_price)::numeric, 10);
  IF v_qty <= 0 THEN
    v_block_reason := 'INVALID_QTY: computed quantity rounds to zero.';
    INSERT INTO public.demo_orders (
      owner_id, portfolio_id, symbol, side, requested_usd, quoted_price_usd,
      fee_usd, slippage_bps, status, blocked_reason, price_source,
      source_dedup_key, order_idempotency_key, raw_log_id, parsed_log_id, is_test
    ) VALUES (
      p_owner_id, v_portfolio.id, upper(btrim(p_symbol)), 'BUY', p_requested_usd, p_quoted_price_usd,
      0, v_portfolio.slippage_bps, 'BLOCKED', v_block_reason, p_price_source,
      p_source_dedup_key, p_order_idempotency_key, p_raw_log_id, p_parsed_log_id, p_is_test
    ) RETURNING id INTO v_order_id;

    RETURN jsonb_build_object(
      'status', 'BLOCKED',
      'duplicate', false,
      'blockedReason', v_block_reason,
      'orderId', v_order_id,
      'executedLiveOrder', false
    );
  END IF;

  v_sl_price := round((v_executed_price * (1.0 - v_portfolio.default_sl_pct / 100.0))::numeric, 10);
  v_tp_price := round((v_executed_price * (1.0 + v_portfolio.default_tp_pct / 100.0))::numeric, 10);

  INSERT INTO public.demo_positions (
    owner_id, portfolio_id, symbol, base_asset, network, contract_address,
    status, initial_qty, remaining_qty, entry_price_usd, entry_notional_usd,
    entry_fee_usd, entry_slippage_bps, stop_loss_price, take_profit_price,
    last_price_usd, last_price_at, unrealized_pnl_usd, realized_pnl_usd, total_fees_usd,
    source_trader, source_dedup_key, order_idempotency_key, is_test
  ) VALUES (
    p_owner_id, v_portfolio.id, upper(btrim(p_symbol)), upper(btrim(p_base_asset)), p_network, p_contract_address,
    'OPEN', v_qty, v_qty, v_executed_price, round(p_requested_usd::numeric, 4),
    v_fee_usd, v_portfolio.slippage_bps, v_sl_price, v_tp_price,
    p_quoted_price_usd, now(), round(((p_quoted_price_usd - v_executed_price) * v_qty)::numeric, 4), 0, v_fee_usd,
    p_source_trader, p_source_dedup_key, p_order_idempotency_key, p_is_test
  ) RETURNING id INTO v_pos_id;

  INSERT INTO public.demo_orders (
    owner_id, portfolio_id, position_id, symbol, side, requested_usd, executed_qty,
    quoted_price_usd, executed_price_usd, fee_usd, slippage_bps, realized_pnl_usd,
    status, price_source, source_dedup_key, order_idempotency_key,
    raw_log_id, parsed_log_id, is_test
  ) VALUES (
    p_owner_id, v_portfolio.id, v_pos_id, upper(btrim(p_symbol)), 'BUY', round(p_requested_usd::numeric, 4), v_qty,
    p_quoted_price_usd, v_executed_price, v_fee_usd, v_portfolio.slippage_bps, 0,
    'FILLED', p_price_source, p_source_dedup_key, p_order_idempotency_key,
    p_raw_log_id, p_parsed_log_id, p_is_test
  ) RETURNING id INTO v_order_id;

  UPDATE public.demo_portfolios
  SET available_cash_usd = round((available_cash_usd - v_total_cost)::numeric, 4),
      updated_at = now()
  WHERE id = v_portfolio.id;

  RETURN jsonb_build_object(
    'status', 'FILLED',
    'duplicate', false,
    'orderId', v_order_id,
    'positionId', v_pos_id,
    'symbol', upper(btrim(p_symbol)),
    'executedQty', v_qty,
    'quotedPriceUsd', p_quoted_price_usd,
    'executedPriceUsd', v_executed_price,
    'feeUsd', v_fee_usd,
    'stopLossPrice', v_sl_price,
    'takeProfitPrice', v_tp_price,
    'availableCashUsd', round((v_portfolio.available_cash_usd - v_total_cost)::numeric, 4),
    'executedLiveOrder', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.demo_execute_buy_atomic(uuid, boolean, text, text, text, text, numeric, numeric, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.demo_execute_buy_atomic(uuid, boolean, text, text, text, text, numeric, numeric, text, text, text, text, text, text) TO service_role;

-- 6. Atomic SELL / Close RPC (service_role only, SECURITY INVOKER, supports FULL, PARTIAL_PERCENT, PARTIAL_QTY, PARTIAL_USD, SL/TP/MANUAL)
CREATE OR REPLACE FUNCTION public.demo_execute_sell_atomic(
  p_owner_id uuid,
  p_is_test boolean,
  p_symbol text,
  p_position_id uuid,
  p_exit_scope text,
  p_exit_percent numeric,
  p_exit_qty numeric,
  p_exit_usd numeric,
  p_quoted_price_usd numeric,
  p_price_source text,
  p_close_reason text,
  p_source_dedup_key text,
  p_order_idempotency_key text,
  p_raw_log_id text DEFAULT NULL,
  p_parsed_log_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_portfolio public.demo_portfolios%ROWTYPE;
  v_pos public.demo_positions%ROWTYPE;
  v_existing_order public.demo_orders%ROWTYPE;
  v_safe_exit_scope text;
  v_target_qty numeric(28, 10);
  v_executed_price numeric(28, 10);
  v_gross_proceeds numeric(20, 4);
  v_fee_usd numeric(20, 4);
  v_net_proceeds numeric(20, 4);
  v_ratio numeric(28, 12);
  v_cost_basis numeric(20, 4);
  v_entry_fee_share numeric(20, 4);
  v_realized_pnl numeric(20, 4);
  v_new_remaining numeric(28, 10);
  v_new_status text;
  v_order_id uuid;
  v_block_reason text;
BEGIN
  PERFORM public.demo_assert_owner(p_owner_id);

  IF p_is_test IS NULL THEN
    RAISE EXCEPTION 'Invalid input: p_is_test is required.';
  END IF;
  IF p_symbol IS NULL OR btrim(p_symbol) = '' THEN
    RAISE EXCEPTION 'Invalid input: p_symbol is required.';
  END IF;
  IF p_order_idempotency_key IS NULL OR btrim(p_order_idempotency_key) = '' THEN
    RAISE EXCEPTION 'Invalid input: p_order_idempotency_key is required.';
  END IF;

  v_safe_exit_scope := CASE
    WHEN p_exit_scope IN ('FULL', 'PARTIAL_PERCENT', 'PARTIAL_QTY', 'PARTIAL_USD', 'UNKNOWN')
      THEN p_exit_scope
    ELSE 'UNKNOWN'
  END;

  PERFORM pg_advisory_xact_lock(hashtext('jarvis_demo:' || p_owner_id::text || ':' || p_is_test::text));

  SELECT * INTO v_portfolio
  FROM public.demo_portfolios
  WHERE owner_id = p_owner_id AND is_test = p_is_test
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'status', 'BLOCKED',
      'duplicate', false,
      'blockedReason', 'NO_DEMO_PORTFOLIO',
      'executedLiveOrder', false
    );
  END IF;

  IF v_portfolio.daily_pnl_date <> CURRENT_DATE THEN
    UPDATE public.demo_portfolios
    SET daily_realized_pnl_usd = 0, daily_pnl_date = CURRENT_DATE, updated_at = now()
    WHERE id = v_portfolio.id;
    v_portfolio.daily_realized_pnl_usd := 0;
    v_portfolio.daily_pnl_date := CURRENT_DATE;
  END IF;

  SELECT * INTO v_existing_order
  FROM public.demo_orders
  WHERE owner_id = p_owner_id AND order_idempotency_key = p_order_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'BLOCKED',
      'duplicate', true,
      'blockedReason', 'Duplicate sell order blocked by order_idempotency_key.',
      'orderId', v_existing_order.id,
      'positionId', v_existing_order.position_id,
      'executedLiveOrder', false
    );
  END IF;

  IF p_position_id IS NOT NULL THEN
    SELECT * INTO v_pos
    FROM public.demo_positions
    WHERE id = p_position_id AND owner_id = p_owner_id AND portfolio_id = v_portfolio.id AND status = 'OPEN'
    FOR UPDATE;
  ELSE
    SELECT * INTO v_pos
    FROM public.demo_positions
    WHERE owner_id = p_owner_id AND portfolio_id = v_portfolio.id AND symbol = upper(btrim(p_symbol)) AND status = 'OPEN'
    ORDER BY opened_at ASC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    v_block_reason := format('NO_OPEN_POSITION: no open demo position for %s.', upper(btrim(p_symbol)));
  ELSIF p_quoted_price_usd IS NULL OR p_quoted_price_usd <= 0 THEN
    v_block_reason := 'PRICE_UNAVAILABLE: invalid or missing market price.';
  END IF;

  IF v_block_reason IS NULL THEN
    v_executed_price := round((p_quoted_price_usd * (1.0 - v_portfolio.slippage_bps / 10000.0))::numeric, 10);
    IF p_exit_scope = 'FULL' THEN
      v_target_qty := v_pos.remaining_qty;
    ELSIF p_exit_scope = 'PARTIAL_PERCENT' AND p_exit_percent > 0 AND p_exit_percent <= 100 THEN
      v_target_qty := round((v_pos.remaining_qty * (p_exit_percent / 100.0))::numeric, 10);
    ELSIF p_exit_scope = 'PARTIAL_QTY' AND p_exit_qty > 0 THEN
      v_target_qty := round(p_exit_qty::numeric, 10);
    ELSIF p_exit_scope = 'PARTIAL_USD' AND p_exit_usd > 0 THEN
      v_target_qty := round((p_exit_usd / v_executed_price)::numeric, 10);
    ELSE
      v_block_reason := format('INVALID_EXIT_SCOPE: %s', COALESCE(p_exit_scope, 'NULL'));
    END IF;
  END IF;

  IF v_block_reason IS NULL AND v_target_qty > v_pos.remaining_qty THEN
    v_block_reason := format('INSUFFICIENT_POSITION_QTY: requested %s exceeds remaining_qty %s.', v_target_qty, v_pos.remaining_qty);
  END IF;

  IF v_block_reason IS NOT NULL THEN
    INSERT INTO public.demo_orders (
      owner_id, portfolio_id, position_id, symbol, side, exit_scope,
      requested_usd, requested_qty, quoted_price_usd, fee_usd, slippage_bps,
      status, blocked_reason, price_source, source_dedup_key, order_idempotency_key,
      raw_log_id, parsed_log_id, is_test
    ) VALUES (
      p_owner_id, v_portfolio.id, v_pos.id, upper(btrim(p_symbol)), 'SELL', v_safe_exit_scope,
      p_exit_usd, p_exit_qty, p_quoted_price_usd, 0, v_portfolio.slippage_bps,
      'BLOCKED', v_block_reason, p_price_source, p_source_dedup_key, p_order_idempotency_key,
      p_raw_log_id, p_parsed_log_id, p_is_test
    ) RETURNING id INTO v_order_id;

    RETURN jsonb_build_object(
      'status', 'BLOCKED',
      'duplicate', false,
      'blockedReason', v_block_reason,
      'orderId', v_order_id,
      'executedLiveOrder', false
    );
  END IF;

  v_gross_proceeds := round((v_target_qty * v_executed_price)::numeric, 4);
  v_fee_usd := round((v_gross_proceeds * (v_portfolio.fee_bps / 10000.0))::numeric, 4);
  v_net_proceeds := round((v_gross_proceeds - v_fee_usd)::numeric, 4);
  v_ratio := v_target_qty / v_pos.initial_qty;
  v_cost_basis := round((v_pos.entry_notional_usd * v_ratio)::numeric, 4);
  v_entry_fee_share := round((v_pos.entry_fee_usd * v_ratio)::numeric, 4);
  v_realized_pnl := round((v_net_proceeds - v_cost_basis - v_entry_fee_share)::numeric, 4);
  v_new_remaining := greatest(0, round((v_pos.remaining_qty - v_target_qty)::numeric, 10));
  v_new_status := CASE WHEN v_new_remaining <= 0.0000000001 THEN 'CLOSED' ELSE 'OPEN' END;
  IF v_new_status = 'CLOSED' THEN
    v_new_remaining := 0;
  END IF;

  UPDATE public.demo_positions
  SET remaining_qty = v_new_remaining,
      status = v_new_status,
      last_price_usd = p_quoted_price_usd,
      last_price_at = now(),
      unrealized_pnl_usd = CASE WHEN v_new_status = 'CLOSED' THEN 0 ELSE round(((p_quoted_price_usd - entry_price_usd) * v_new_remaining)::numeric, 4) END,
      realized_pnl_usd = round((realized_pnl_usd + v_realized_pnl)::numeric, 4),
      total_fees_usd = round((total_fees_usd + v_fee_usd)::numeric, 4),
      close_reason = CASE WHEN v_new_status = 'CLOSED' THEN COALESCE(p_close_reason, 'SIGNAL_SELL') ELSE close_reason END,
      closed_at = CASE WHEN v_new_status = 'CLOSED' THEN now() ELSE closed_at END,
      updated_at = now()
  WHERE id = v_pos.id;

  INSERT INTO public.demo_orders (
    owner_id, portfolio_id, position_id, symbol, side, exit_scope,
    requested_usd, requested_qty, executed_qty, quoted_price_usd, executed_price_usd,
    fee_usd, slippage_bps, realized_pnl_usd, status, price_source,
    source_dedup_key, order_idempotency_key, raw_log_id, parsed_log_id, is_test
  ) VALUES (
    p_owner_id, v_portfolio.id, v_pos.id, upper(btrim(p_symbol)), 'SELL', v_safe_exit_scope,
    p_exit_usd, p_exit_qty, v_target_qty, p_quoted_price_usd, v_executed_price,
    v_fee_usd, v_portfolio.slippage_bps, v_realized_pnl, 'FILLED', p_price_source,
    p_source_dedup_key, p_order_idempotency_key, p_raw_log_id, p_parsed_log_id, p_is_test
  ) RETURNING id INTO v_order_id;

  UPDATE public.demo_portfolios
  SET available_cash_usd = round((available_cash_usd + v_net_proceeds)::numeric, 4),
      daily_realized_pnl_usd = round((daily_realized_pnl_usd + v_realized_pnl)::numeric, 4),
      updated_at = now()
  WHERE id = v_portfolio.id;

  RETURN jsonb_build_object(
    'status', 'FILLED',
    'duplicate', false,
    'orderId', v_order_id,
    'positionId', v_pos.id,
    'positionStatus', v_new_status,
    'closeReason', CASE WHEN v_new_status = 'CLOSED' THEN COALESCE(p_close_reason, 'SIGNAL_SELL') ELSE NULL END,
    'symbol', upper(btrim(p_symbol)),
    'executedQty', v_target_qty,
    'remainingQty', v_new_remaining,
    'quotedPriceUsd', p_quoted_price_usd,
    'executedPriceUsd', v_executed_price,
    'feeUsd', v_fee_usd,
    'realizedPnlUsd', v_realized_pnl,
    'availableCashUsd', round((v_portfolio.available_cash_usd + v_net_proceeds)::numeric, 4),
    'executedLiveOrder', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.demo_execute_sell_atomic(uuid, boolean, text, uuid, text, numeric, numeric, numeric, numeric, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.demo_execute_sell_atomic(uuid, boolean, text, uuid, text, numeric, numeric, numeric, numeric, text, text, text, text, text, text) TO service_role;

COMMIT;
