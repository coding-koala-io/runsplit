CREATE TABLE suites (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL CONSTRAINT suites_slug_key UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  rules jsonb NOT NULL,
  golden_run_id integer,
  is_demo boolean NOT NULL DEFAULT false,
  bundle_downloaded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE runs (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  suite_id integer NOT NULL REFERENCES suites (id) ON DELETE CASCADE,
  label text NOT NULL,
  format text NOT NULL,
  created_at timestamptz NOT NULL,
  step_count integer NOT NULL,
  hidden jsonb NOT NULL,
  skipped_lines jsonb NOT NULL,
  kept_after_cut integer,
  compared_with_run_id integer REFERENCES runs (id) ON DELETE SET NULL,
  first_difference jsonb
);

ALTER TABLE suites ADD FOREIGN KEY (golden_run_id) REFERENCES runs (id) ON DELETE SET NULL;

CREATE TABLE steps (
  run_id integer NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  idx integer NOT NULL,
  tool text NOT NULL,
  args jsonb NOT NULL,
  status text NOT NULL,
  exit_code double precision,
  output text,
  tokens double precision,
  duration_ms double precision,
  cwd text,
  PRIMARY KEY (run_id, idx)
);

CREATE TABLE settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE waitlist (
  email text PRIMARY KEY,
  joined_at timestamptz NOT NULL,
  news boolean NOT NULL
);

CREATE TABLE usage (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL,
  event text NOT NULL CHECK (event IN ('run', 'ingest-failed', 'bundle')),
  suite_number integer,
  format text,
  steps integer,
  verdict text,
  failed_rules text[] NOT NULL,
  edge_case text
);

CREATE INDEX runs_suite_history ON runs (suite_id, created_at DESC, id DESC);
CREATE INDEX runs_compared_with ON runs (compared_with_run_id);
CREATE INDEX suites_golden_run ON suites (golden_run_id);
CREATE INDEX usage_at ON usage (at);
