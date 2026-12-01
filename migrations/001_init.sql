CREATE TABLE roles (
  code text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE users (
  id serial PRIMARY KEY,
  username text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_roles (
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_code text NOT NULL REFERENCES roles(code),
  PRIMARY KEY (user_id, role_code)
);

CREATE TABLE divisions (
  code text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE user_scopes (
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  division text NOT NULL REFERENCES divisions(code),
  PRIMARY KEY (user_id, division)
);

CREATE TABLE revoked_tokens (
  jti text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

CREATE TABLE cost_codes (code text PRIMARY KEY, name text NOT NULL);
CREATE TABLE cost_centers (code text PRIMARY KEY, name text NOT NULL);
CREATE TABLE projects (code text PRIMARY KEY, name text NOT NULL);

CREATE TABLE budget_plans (
  id serial PRIMARY KEY,
  year int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  division text NOT NULL REFERENCES divisions(code),
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','PENDING_OWNER','PENDING_FAD','ACTIVE','RETURNED')),
  note text,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  approved_at timestamptz,
  UNIQUE (year, division)
);

CREATE TABLE budget_lines (
  id serial PRIMARY KEY,
  plan_id int NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
  cost_code text NOT NULL REFERENCES cost_codes(code),
  cost_center text NOT NULL REFERENCES cost_centers(code),
  project_code text REFERENCES projects(code),
  amount numeric(20,2) NOT NULL CHECK (amount > 0)
);
CREATE UNIQUE INDEX budget_lines_key
  ON budget_lines (plan_id, cost_code, cost_center, COALESCE(project_code, ''));

CREATE TABLE budget_ledger (
  id bigserial PRIMARY KEY,
  line_id int NOT NULL REFERENCES budget_lines(id),
  type text NOT NULL
    CHECK (type IN ('APPROVE','ADJUST_IN','ADJUST_OUT','RESERVE','RELEASE','ACTUAL')),
  amount numeric(20,2) NOT NULL CHECK (amount > 0),
  ref_type text,
  ref_id text,
  note text,
  created_by int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX budget_ledger_line ON budget_ledger (line_id);
CREATE INDEX budget_ledger_ref ON budget_ledger (line_id, ref_type, ref_id);

CREATE TABLE approvals (
  id serial PRIMARY KEY,
  entity_type text NOT NULL,
  entity_id int NOT NULL,
  step text NOT NULL,
  actor_id int NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('APPROVE','RETURN','REJECT')),
  comment text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE budget_adjustments (
  id serial PRIMARY KEY,
  type text NOT NULL CHECK (type IN ('SUPPLEMENT','TRANSFER','ADJUST')),
  source_line_id int REFERENCES budget_lines(id),
  target_line_id int REFERENCES budget_lines(id),
  amount numeric(20,2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by int REFERENCES users(id),
  decided_at timestamptz,
  decision_comment text,
  CHECK (
    (type = 'SUPPLEMENT' AND target_line_id IS NOT NULL AND source_line_id IS NULL) OR
    (type = 'TRANSFER' AND target_line_id IS NOT NULL AND source_line_id IS NOT NULL
      AND target_line_id <> source_line_id) OR
    (type = 'ADJUST' AND source_line_id IS NOT NULL AND target_line_id IS NULL)
  )
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor_id int,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  before jsonb,
  after jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER budget_ledger_append_only
  BEFORE UPDATE OR DELETE ON budget_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
