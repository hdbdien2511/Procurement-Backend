-- Loại bước duyệt, ngân sách BAU/NEW, đánh giá nhà cung cấp.

-- Dữ liệu cũ gán BAU, FAD cần rà lại.
ALTER TABLE cost_codes ADD COLUMN expense_type text NOT NULL DEFAULT 'BAU' CHECK (expense_type IN ('BAU','NEW'));
ALTER TABLE budget_lines ADD COLUMN expense_type text NOT NULL DEFAULT 'BAU' CHECK (expense_type IN ('BAU','NEW'));
DROP INDEX budget_lines_key;
CREATE UNIQUE INDEX budget_lines_key
  ON budget_lines (plan_id, cost_code, cost_center, COALESCE(project_code, ''), expense_type);

ALTER TABLE approvals ADD COLUMN kind text CHECK (kind IN ('CONTROL','APPROVE'));

ALTER TABLE workflows DROP CONSTRAINT workflows_entity_type_check;
ALTER TABLE workflows ADD CONSTRAINT workflows_entity_type_check
  CHECK (entity_type IN ('budget_plan','budget_adjustment','supplier','supplier_evaluation'));

-- Chỉ lưu tiêu chí mở rộng (30%). Tiêu chí tiêu chuẩn (70%) cố định trong mã.
CREATE TABLE evaluation_criteria (
  id serial PRIMARY KEY,
  group_id int NOT NULL REFERENCES supplier_groups(id),
  year int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  name text NOT NULL,
  weight int NOT NULL CHECK (weight BETWEEN 1 AND 29),
  UNIQUE (group_id, year, name)
);

CREATE TABLE supplier_evaluations (
  id serial PRIMARY KEY,
  supplier_id int NOT NULL REFERENCES suppliers(id),
  year int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  type text NOT NULL CHECK (type IN ('ANNUAL','AD_HOC')),
  criteria jsonb NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PENDING','APPROVED','REJECTED')),
  score numeric(3,1),
  rank text CHECK (rank IN ('A','B','C','A*')),
  flow jsonb,
  step_index int NOT NULL DEFAULT 0,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_by int REFERENCES users(id),
  submitted_at timestamptz,
  decided_by int REFERENCES users(id),
  decided_at timestamptz,
  decision_comment text
);
-- Một NCC không có hai đợt đang chạy, và mỗi năm chỉ một đợt đầu năm không bị từ chối.
CREATE UNIQUE INDEX supplier_evaluations_running ON supplier_evaluations (supplier_id) WHERE status IN ('OPEN','PENDING');
CREATE UNIQUE INDEX supplier_evaluations_annual ON supplier_evaluations (supplier_id, year)
  WHERE type = 'ANNUAL' AND status <> 'REJECTED';

CREATE TABLE evaluation_raters (
  evaluation_id int NOT NULL REFERENCES supplier_evaluations(id) ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users(id),
  scores jsonb,
  comment text,
  submitted_at timestamptz,
  PRIMARY KEY (evaluation_id, user_id)
);

INSERT INTO role_permissions (role_code, permission_code)
SELECT r, p FROM (VALUES
  ('supplier_evaluation.view', ARRAY['BMS_OFFICER','BMS_MANAGER','FAD_BUDGET','FAD_ACCOUNTANT','APPROVER','EXECUTIVE','INTERNAL_AUDITOR']),
  ('supplier_eval.manage', ARRAY['BMS_OFFICER','BMS_MANAGER','FAD_BUDGET']),
  ('supplier_evaluation.approve', ARRAY['BMS_MANAGER','APPROVER','EXECUTIVE'])
) AS m(p, roles) CROSS JOIN LATERAL unnest(m.roles) AS r
ON CONFLICT DO NOTHING;
