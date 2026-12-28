-- QT-02: phiếu duyệt xong chờ FAD áp dụng chính thức; TGĐ và AGM phê duyệt ngoài hệ thống.
ALTER TABLE budget_plans DROP CONSTRAINT budget_plans_status_check;
ALTER TABLE budget_plans ADD CONSTRAINT budget_plans_status_check
  CHECK (status IN ('DRAFT','PENDING','APPROVED','ACTIVE','RETURNED','CANCELLED'));

CREATE TABLE budget_applications (
  id serial PRIMARY KEY,
  year int NOT NULL,
  reference text NOT NULL,
  plan_count int NOT NULL,
  total numeric(20,2) NOT NULL,
  applied_by int NOT NULL REFERENCES users(id),
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Bản chụp số liệu mỗi lần phiếu bị trả lại, không ghi đè (BR-02 của QT-02).
CREATE TABLE budget_plan_versions (
  id serial PRIMARY KEY,
  plan_id int NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
  version int NOT NULL,
  reason text NOT NULL,
  lines jsonb NOT NULL,
  total numeric(20,2) NOT NULL,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, version)
);

INSERT INTO role_permissions (role_code, permission_code)
SELECT r, p FROM (VALUES
  ('budget_plan.apply', ARRAY['FAD_BUDGET'])
) AS m(p, roles) CROSS JOIN LATERAL unnest(m.roles) AS r
ON CONFLICT DO NOTHING;
