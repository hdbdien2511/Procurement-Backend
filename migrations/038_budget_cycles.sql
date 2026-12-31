-- Ngân sách v1.1, đợt A: kỳ ngân sách, thực chi năm trước, Phòng ban trong phạm vi ngân sách.
ALTER TABLE divisions ADD COLUMN budget_control boolean NOT NULL DEFAULT true;
CREATE OR REPLACE VIEW public_divisions AS SELECT code, name, group_name, active, budget_control FROM divisions;

CREATE TABLE budget_cycles (
  id serial PRIMARY KEY,
  year int NOT NULL UNIQUE CHECK (year BETWEEN 2000 AND 2100),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','OPEN','CLOSED')),
  -- {departmentSubmit, fadReview, groupApproval, seniorApproval}: ngày dạng YYYY-MM-DD.
  deadlines jsonb NOT NULL DEFAULT '{}',
  variance_pct numeric(6,2) NOT NULL DEFAULT 10 CHECK (variance_pct >= 0),
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Thực chi theo tháng do FAD nạp (chưa nối SUN, Q-08).
CREATE TABLE budget_actual_batches (
  id serial PRIMARY KEY,
  year int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  file_name text,
  row_count int NOT NULL,
  total numeric(18,2) NOT NULL,
  imported_by int NOT NULL REFERENCES users(id),
  imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE budget_actuals (
  id serial PRIMARY KEY,
  batch_id int NOT NULL REFERENCES budget_actual_batches(id),
  year int NOT NULL,
  month int NOT NULL CHECK (month BETWEEN 1 AND 12),
  division text NOT NULL,
  cost_code text NOT NULL,
  amount numeric(18,2) NOT NULL
);
CREATE INDEX budget_actuals_key ON budget_actuals (year, division, cost_code);

INSERT INTO role_permissions (role_code, permission_code)
  SELECT code, 'budget_cycle.manage' FROM roles WHERE code = 'FAD_BUDGET'
  ON CONFLICT DO NOTHING;
