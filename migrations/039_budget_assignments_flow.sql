-- Ngân sách v1.1, đợt B và C: giao việc theo Main Item / mã chi phí, diễn giải, tệp minh chứng, luồng GĐNV → FAD → GĐĐH.
ALTER TABLE budget_plans ADD COLUMN from_cycle boolean NOT NULL DEFAULT false;
ALTER TABLE budget_plans ADD COLUMN revision int NOT NULL DEFAULT 1;
ALTER TABLE budget_lines ADD COLUMN justification text;

CREATE TABLE budget_assignments (
  id serial PRIMARY KEY,
  plan_id int NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users(id),
  -- Đúng một trong hai: Main Item (budget_level) hoặc mã chi phí.
  budget_level text,
  cost_code text,
  due_at date,
  submitted_at timestamptz,
  revoked_at timestamptz,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((budget_level IS NULL) <> (cost_code IS NULL))
);
CREATE INDEX budget_assignments_plan ON budget_assignments (plan_id);

CREATE TABLE budget_attachments (
  id serial PRIMARY KEY,
  year int NOT NULL,
  plan_id int REFERENCES budget_plans(id),
  cost_code text,
  category text NOT NULL CHECK (category IN ('TEMPLATE','EVIDENCE','SUBMISSION','APPROVAL_PROOF')),
  -- Các phiên bản của cùng một tệp dùng chung file_group.
  file_group uuid NOT NULL,
  version int NOT NULL,
  name text NOT NULL,
  mime text NOT NULL,
  size int NOT NULL,
  sha256 text NOT NULL,
  object_key uuid NOT NULL,
  scan_status text NOT NULL,
  note text,
  uploaded_by int NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_group, version)
);
CREATE INDEX budget_attachments_plan ON budget_attachments (plan_id);

-- GĐNV/TPNV được tự nhập số và giao việc cho chuyên viên.
INSERT INTO role_permissions (role_code, permission_code)
  SELECT r.code, p FROM roles r CROSS JOIN (VALUES ('budget_plan.edit'), ('budget_plan.assign')) AS v(p)
  WHERE r.code = 'BUDGET_OWNER'
  ON CONFLICT DO NOTHING;

-- Mẫu luồng đã lưu thêm bước GĐĐH sau FAD. Khối không có GĐĐH thì bước này được bỏ qua.
UPDATE workflows SET steps = steps || jsonb_build_array(jsonb_build_object(
    'id', 'gddh', 'name', 'GĐĐH Khối phê duyệt', 'role', 'GROUP_DIRECTOR', 'kind', 'APPROVE', 'minAmount', NULL, 'optional', true))
  WHERE entity_type = 'budget_plan'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(steps) s WHERE s->>'role' = 'GROUP_DIRECTOR');
