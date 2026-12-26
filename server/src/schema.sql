-- Assembly Point schema (D8 + implementation columns needed by the drill engine).
CREATE TABLE IF NOT EXISTS households (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  generation TEXT NOT NULL DEFAULT '1',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  workos_user_id TEXT,
  display_name TEXT NOT NULL,
  email TEXT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'family', 'sitter')),
  active INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_people_household ON people(household_id);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  box_file_id TEXT,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('household', 'family', 'owner_only')),
  mime TEXT,
  sha256 TEXT,
  extracted_text TEXT,
  expires_on TEXT,
  status TEXT NOT NULL DEFAULT 'parsed' CHECK (status IN ('parsed', 'needs_facts')),
  source TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('fixture', 'upload', 'record')),
  uploaded_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_household ON documents(household_id);

CREATE TABLE IF NOT EXISTS facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  value TEXT NOT NULL,
  category TEXT,
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('household', 'family', 'owner_only')),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('document', 'voice', 'text', 'owner', 'seed')),
  source_document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  box_file_id TEXT,
  quote TEXT,
  verified_at TEXT,
  expires_on TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_facts_household ON facts(household_id, subject, predicate, status);

CREATE TABLE IF NOT EXISTS conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  subject_key TEXT NOT NULL,
  predicate TEXT NOT NULL,
  fact_ids_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_fact_id INTEGER,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conflicts_household ON conflicts(household_id, status);

CREATE TABLE IF NOT EXISTS drill_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  drill_key TEXT NOT NULL,
  started_by TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  summary_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_drill_runs_household ON drill_runs(household_id, drill_key);

CREATE TABLE IF NOT EXISTS verdicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES drill_runs(id) ON DELETE CASCADE,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  requirement_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('met', 'unmet', 'unknown')),
  rationale TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  jev_json TEXT,
  rule_hits_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_verdicts_run ON verdicts(run_id);

CREATE TABLE IF NOT EXISTS fixes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  drill_key TEXT,
  requirement_key TEXT,
  kind TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  actor TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  asked_by_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  asked_by_role TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'refused')),
  answer_text TEXT,
  answer_fact_id INTEGER REFERENCES facts(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  answered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_questions_household ON questions(household_id, status);

CREATE TABLE IF NOT EXISTS watch_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  findings_json TEXT NOT NULL,
  emailed INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('ice_card', 'drill_report')),
  box_file_id TEXT,
  box_file_name TEXT,
  meta_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id INTEGER,
  actor_kind TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  target TEXT,
  meta_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_household ON audit_events(household_id, created_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
