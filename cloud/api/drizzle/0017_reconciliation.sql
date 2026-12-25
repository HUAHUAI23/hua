CREATE TABLE ops.reconciliation_runs (
  id uuid PRIMARY KEY,
  report_date date NOT NULL,
  source text NOT NULL CHECK (source IN ('scheduler', 'manual')),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  summary jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object'),
  findings jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(findings) = 'array')
);
--> statement-breakpoint
CREATE INDEX reconciliation_runs_date_time ON ops.reconciliation_runs (report_date, checked_at DESC, id DESC);
--> statement-breakpoint
CREATE FUNCTION ops.reject_reconciliation_run_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Reconciliation audit runs are append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reconciliation_runs_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON ops.reconciliation_runs
  FOR EACH STATEMENT EXECUTE FUNCTION ops.reject_reconciliation_run_edit();
--> statement-breakpoint
CREATE TABLE ops.reconciliation_days (
  report_date date PRIMARY KEY,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'alert_pending', 'clean', 'discrepancy')),
  last_run_id uuid REFERENCES ops.reconciliation_runs(id),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  retry_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  trade_progress jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(trade_progress) = 'object'),
  last_error_code text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (status IN ('pending', 'alert_pending') OR lease_token IS NULL),
  CHECK (status = 'pending' OR trade_progress = '{}'),
  CHECK ((status = 'pending') = (last_run_id IS NULL))
);
--> statement-breakpoint
CREATE INDEX reconciliation_days_due ON ops.reconciliation_days (retry_at, report_date)
  WHERE status IN ('pending', 'alert_pending');
