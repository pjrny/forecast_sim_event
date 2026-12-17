-- simulations_db — D1 schema for the general Simulations Worker (pjrny-simulations).
-- DESIGN ONLY (PR #14, core change, awaiting 3rd brain review). Not created, not deployed.
-- Separate database from festival_calibration. Every table carries sim_domain so the
-- Political-Economic Simulator ('polecon') can share the Worker and database later.
-- Run id scheme (one scheme everywhere): run_id = 'sim_' || uuid (crypto.randomUUID(), unique per run);
-- input_sha256 = SHA-256 hex of canonical (recursively key-sorted, no whitespace) normalized input JSON;
-- engine_version = hash of engine files + model JSONs. Same inputs + same engine_version => same results.

CREATE TABLE IF NOT EXISTS engine_versions (
  sim_domain      TEXT NOT NULL CHECK (sim_domain IN ('festival','polecon')),
  engine_version  TEXT NOT NULL,
  git_sha         TEXT,
  created_at      TEXT NOT NULL,
  notes           TEXT,
  PRIMARY KEY (sim_domain, engine_version)
);

CREATE TABLE IF NOT EXISTS runs (
  run_id          TEXT PRIMARY KEY CHECK (run_id LIKE 'sim\_%' ESCAPE '\'),
  sim_domain      TEXT NOT NULL CHECK (sim_domain IN ('festival','polecon')),
  kind            TEXT NOT NULL,          -- reconcile | simulate | eval | benchmark | sweep | fit | replicate
  engine_version  TEXT NOT NULL,
  input_sha256    TEXT NOT NULL CHECK (length(input_sha256) = 64),
  input_json      TEXT NOT NULL,          -- canonical normalized input
  caller          TEXT NOT NULL,          -- bot name from the token map, never a person
  draws           INTEGER CHECK (draws IS NULL OR (draws BETWEEN 1 AND 20000)),
  seed            INTEGER,
  status          TEXT NOT NULL DEFAULT 'done', -- queued | running | done | failed
  created_at      TEXT NOT NULL,
  finished_at     TEXT,
  cpu_ms          INTEGER
);
CREATE INDEX IF NOT EXISTS runs_by_input ON runs (sim_domain, input_sha256, engine_version);
CREATE INDEX IF NOT EXISTS runs_by_time  ON runs (sim_domain, created_at);

CREATE TABLE IF NOT EXISTS run_results (
  run_id      TEXT NOT NULL REFERENCES runs(run_id),
  sim_domain  TEXT NOT NULL,
  key         TEXT NOT NULL,              -- e.g. 'deterministic', 'cell:city|15-50k|half', snapshot id
  metric      TEXT NOT NULL,              -- e.g. net, revenue, expenses, ticket_revenue, break_even_per_head, G3, K2
  value       REAL,
  p10         REAL,
  p50         REAL,
  p90         REAL,
  in_band     INTEGER,
  PRIMARY KEY (run_id, key, metric)
);

CREATE TABLE IF NOT EXISTS snapshots (
  snapshot_id    TEXT NOT NULL,
  sim_domain     TEXT NOT NULL,
  version        INTEGER NOT NULL,
  json           TEXT NOT NULL,           -- snapshot.v1 / decisions snapshot; every input tagged sourced|assumed
  event_type     TEXT,
  size_band      TEXT,
  muse_grade     TEXT,
  assumed_share  REAL,                    -- share of inputs tagged 'assumed'
  status         TEXT NOT NULL DEFAULT 'active', -- active | superseded
  created_at     TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, version)
);

CREATE TABLE IF NOT EXISTS baselines (
  baseline_id     TEXT PRIMARY KEY,
  sim_domain      TEXT NOT NULL,
  engine_version  TEXT NOT NULL,
  grid_json       TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  approved_by     TEXT
);

-- Fitted multipliers. Auto-apply ONLY if 0.75 <= suggested <= 1.35 AND confidence/hold-out gates pass;
-- anything else is status 'pending_review' (3rd brain / Oscar) and is never auto-applied.
CREATE TABLE IF NOT EXISTS suggestions (
  suggestion_id  TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL REFERENCES runs(run_id),
  sim_domain     TEXT NOT NULL,
  segment        TEXT NOT NULL,
  param          TEXT NOT NULL,
  current        REAL NOT NULL,
  suggested      REAL NOT NULL,
  ci_low         REAL,
  ci_high        REAL,
  confidence     TEXT,                    -- low | medium | high
  status         TEXT NOT NULL CHECK (status IN ('proposed','auto_applicable','pending_review','accepted','rejected')),
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  job_id        TEXT PRIMARY KEY,
  sim_domain    TEXT NOT NULL,
  kind          TEXT NOT NULL,
  chunks_total  INTEGER,
  chunks_done   INTEGER,
  status        TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

-- Daily usage per bot, for in-Worker caps (runs/day, draws/day) during the ease-in rollout.
CREATE TABLE IF NOT EXISTS usage_daily (
  day         TEXT NOT NULL,              -- YYYY-MM-DD (UTC)
  caller      TEXT NOT NULL,
  sim_domain  TEXT NOT NULL,
  runs        INTEGER NOT NULL DEFAULT 0,
  draws       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, caller, sim_domain)
);
