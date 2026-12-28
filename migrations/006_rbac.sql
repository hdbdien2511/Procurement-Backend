-- Khung phân quyền: vai trò và quyền cấu hình được, hạn mức, ủy quyền.

ALTER TABLE roles
  ADD COLUMN is_system boolean NOT NULL DEFAULT false,
  ADD COLUMN read_all boolean NOT NULL DEFAULT false,
  ADD COLUMN write_all boolean NOT NULL DEFAULT false,
  ADD COLUMN active boolean NOT NULL DEFAULT true;

INSERT INTO roles (code, name) VALUES
  ('REQUESTER', 'Đơn vị đề xuất'),
  ('BUDGET_OWNER', 'Owner Budget'),
  ('BMS_OFFICER', 'BMS - chuyên viên'),
  ('BMS_MANAGER', 'BMS - quản lý'),
  ('FAD_BUDGET', 'FAD - ngân sách'),
  ('FAD_CHECKER_1', 'FAD - kiểm soát 1'),
  ('FAD_CHECKER_2', 'FAD - kiểm soát 2'),
  ('FAD_ACCOUNTANT', 'FAD - kế toán'),
  ('FAD_TREASURY', 'FAD - thủ quỹ'),
  ('LEGAL_REVIEWER', 'Pháp chế'),
  ('DOMAIN_EXPERT', 'Chuyên gia chuyên môn'),
  ('APPROVER', 'Người phê duyệt'),
  ('EXECUTIVE', 'Lãnh đạo'),
  ('SUPPLIER_USER', 'Nhà cung cấp'),
  ('INTERNAL_AUDITOR', 'Kiểm toán nội bộ'),
  ('SUPER_ADMIN', 'Quản trị hệ thống (CNTT)'),
  ('ADMIN', 'Quản trị nghiệp vụ mua sắm')
ON CONFLICT (code) DO NOTHING;

-- SYSTEM_ADMIN cũ thành SUPER_ADMIN.
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'SUPER_ADMIN' FROM user_roles WHERE role_code = 'SYSTEM_ADMIN'
  ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE role_code = 'SYSTEM_ADMIN';
DELETE FROM roles WHERE code = 'SYSTEM_ADMIN';

UPDATE roles SET is_system = true WHERE code IN ('SUPER_ADMIN', 'ADMIN');
UPDATE roles SET read_all = true WHERE code IN ('FAD_BUDGET', 'APPROVER', 'EXECUTIVE', 'INTERNAL_AUDITOR', 'ADMIN');
UPDATE roles SET write_all = true WHERE code = 'FAD_BUDGET';

CREATE TABLE role_permissions (
  role_code text NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  permission_code text NOT NULL,
  PRIMARY KEY (role_code, permission_code)
);

-- Đúng bằng các requireRole trước đây. Quyền của SUPER_ADMIN và ADMIN nằm trong mã.
INSERT INTO role_permissions (role_code, permission_code)
SELECT r, p FROM (VALUES
  ('budget_plan.view', ARRAY['REQUESTER','BUDGET_OWNER','FAD_BUDGET','APPROVER','EXECUTIVE','INTERNAL_AUDITOR']),
  ('budget_plan.edit', ARRAY['REQUESTER','FAD_BUDGET']),
  ('budget_plan.import', ARRAY['FAD_BUDGET']),
  ('budget_plan.approve', ARRAY['BUDGET_OWNER','FAD_BUDGET','APPROVER','EXECUTIVE']),
  ('budget_adjustment.view', ARRAY['REQUESTER','BUDGET_OWNER','FAD_BUDGET','APPROVER','EXECUTIVE','INTERNAL_AUDITOR']),
  ('budget_adjustment.create', ARRAY['REQUESTER','BUDGET_OWNER','FAD_BUDGET']),
  ('budget_adjustment.approve', ARRAY['BUDGET_OWNER','FAD_BUDGET','APPROVER','EXECUTIVE']),
  ('budget_control.view', ARRAY['BUDGET_OWNER','FAD_BUDGET','APPROVER','EXECUTIVE']),
  ('budget_ledger.view', ARRAY['FAD_BUDGET','INTERNAL_AUDITOR']),
  ('budget_ledger.post', ARRAY['FAD_BUDGET']),
  ('supplier.view', ARRAY['REQUESTER','BMS_OFFICER','BMS_MANAGER','FAD_ACCOUNTANT','APPROVER','EXECUTIVE','INTERNAL_AUDITOR']),
  ('supplier.create', ARRAY['BMS_OFFICER']),
  ('supplier.approve', ARRAY['BMS_MANAGER','FAD_ACCOUNTANT','APPROVER','EXECUTIVE']),
  ('supplier_group.manage', ARRAY['BMS_MANAGER']),
  ('catalog.manage', ARRAY['FAD_BUDGET']),
  ('currency.manage', ARRAY['FAD_BUDGET']),
  ('audit.view', ARRAY['INTERNAL_AUDITOR'])
) AS m(p, roles) CROSS JOIN LATERAL unnest(m.roles) AS r;

CREATE TABLE approval_limits (
  role_code text NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN ('budget_plan','budget_adjustment','supplier')),
  max_amount numeric(20,2) NOT NULL CHECK (max_amount >= 0),
  PRIMARY KEY (role_code, entity_type)
);

CREATE TABLE delegations (
  id serial PRIMARY KEY,
  from_user int NOT NULL REFERENCES users(id),
  to_user int NOT NULL REFERENCES users(id),
  role_code text NOT NULL REFERENCES roles(code),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text,
  revoked_at timestamptz,
  revoked_by int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user <> to_user),
  CHECK (ends_at > starts_at)
);
CREATE INDEX delegations_to ON delegations (to_user) WHERE revoked_at IS NULL;

ALTER TABLE approvals ADD COLUMN on_behalf_of int REFERENCES users(id);
