-- Duyệt danh sách NCC đầu năm: Phòng ban lập theo nhóm dịch vụ, rà soát, Ban mua sắm biểu quyết (trên 50%).
-- Trong năm trình bổ sung theo cùng đường đi.
ALTER TABLE workflows DROP CONSTRAINT workflows_entity_type_check;
ALTER TABLE workflows ADD CONSTRAINT workflows_entity_type_check
  CHECK (entity_type IN ('budget_plan','budget_adjustment','supplier','supplier_evaluation','supplier_list','to_trinh','hop_dong','phu_luc'));

CREATE TABLE supplier_list_cycles (
  year int PRIMARY KEY CHECK (year BETWEEN 2000 AND 2100),
  deadline date NOT NULL,
  created_by int NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE supplier_list_packages (
  id serial PRIMARY KEY,
  year int NOT NULL REFERENCES supplier_list_cycles(year),
  status text NOT NULL DEFAULT 'VOTING' CHECK (status IN ('VOTING','APPROVED','REJECTED','CANCELLED')),
  -- Thành viên Ban mua sắm tại lúc trình, đổi vai trò sau đó không ảnh hưởng gói đang biểu quyết.
  members int[] NOT NULL,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE UNIQUE INDEX supplier_list_packages_voting ON supplier_list_packages (year) WHERE status = 'VOTING';

CREATE TABLE supplier_list_votes (
  package_id int NOT NULL REFERENCES supplier_list_packages(id),
  user_id int NOT NULL REFERENCES users(id),
  agree boolean NOT NULL,
  comment text,
  voted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (package_id, user_id)
);

CREATE TABLE supplier_list_submissions (
  id serial PRIMARY KEY,
  year int NOT NULL REFERENCES supplier_list_cycles(year),
  division text NOT NULL REFERENCES divisions(code),
  kind text NOT NULL CHECK (kind IN ('ANNUAL','SUPPLEMENT')),
  reason text,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','REVIEWED','IN_PACKAGE','APPROVED','RETURNED')),
  flow jsonb NOT NULL,
  step_index int NOT NULL DEFAULT 0,
  package_id int REFERENCES supplier_list_packages(id),
  decision_comment text,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Mỗi Phòng ban chỉ một hồ sơ đang chạy trong một năm.
CREATE UNIQUE INDEX supplier_list_submissions_running ON supplier_list_submissions (year, division)
  WHERE status IN ('PENDING','REVIEWED','IN_PACKAGE');

-- Bản chụp danh sách tại lúc trình: sửa danh mục NCC sau đó không đổi hồ sơ đã trình.
CREATE TABLE supplier_list_items (
  id serial PRIMARY KEY,
  submission_id int NOT NULL REFERENCES supplier_list_submissions(id),
  supplier_id int NOT NULL REFERENCES suppliers(id),
  service_type text,
  service_detail text NOT NULL,
  supplier_status text NOT NULL,
  score numeric(5,2),
  rank text,
  evaluation_year int,
  removed_at timestamptz,
  removed_by int REFERENCES users(id),
  removed_reason text
);
CREATE INDEX supplier_list_items_submission ON supplier_list_items (submission_id);

INSERT INTO roles (code, name) VALUES ('BMS_COMMITTEE', 'Mua sắm - Thành viên Ban mua sắm (GĐĐH)')
ON CONFLICT (code) DO NOTHING;
UPDATE roles SET active = true, read_all = true WHERE code = 'BMS_COMMITTEE';

INSERT INTO role_permissions (role_code, permission_code)
  SELECT r.code, v.p FROM (VALUES
    ('BMS_COMMITTEE', 'supplier_list.view'), ('BMS_COMMITTEE', 'supplier_list.decide'), ('BMS_COMMITTEE', 'supplier.view'),
    ('BUDGET_OWNER', 'supplier_list.view'), ('BUDGET_OWNER', 'supplier_list.approve'),
    ('GROUP_DIRECTOR', 'supplier_list.view'), ('GROUP_DIRECTOR', 'supplier_list.approve'),
    ('FAD_BUDGET', 'supplier_list.view'), ('FAD_BUDGET', 'supplier_list.approve'), ('FAD_BUDGET', 'supplier_list.package'),
    ('BMS_OFFICER', 'supplier_list.view'), ('BMS_OFFICER', 'supplier_list.package'),
    ('BMS_MANAGER', 'supplier_list.view'), ('BMS_MANAGER', 'supplier_list.package')
  ) AS v(r, p) JOIN roles r ON r.code = v.r
  ON CONFLICT DO NOTHING;
