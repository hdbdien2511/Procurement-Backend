-- Vai trò tách theo bốn mảng: Ngân sách, Tờ trình, Hợp đồng, Mua sắm. Quyền của các vai trò dưới đây được đặt lại.
-- Người đang giữ vai trò cũ được gán thêm vai trò mới tương ứng nên không mất việc đang làm. Sao lưu trước khi chạy.

INSERT INTO roles (code, name) VALUES
  ('FAD_BUDGET_APPROVER', 'Ngân sách - Phê duyệt (FAD)'),
  ('SUBMISSION_REQUESTER', 'Tờ trình - Lập, gửi'),
  ('SUBMISSION_CONFIRMER', 'Tờ trình - Phê duyệt (FAD)'),
  ('CONTRACT_REQUESTER', 'Hợp đồng - Lập, gửi'),
  ('CONTRACT_CONFIRMER', 'Hợp đồng - Xác nhận ký (FAD)'),
  ('PURCHASE_REQUESTER', 'Mua sắm - Đề xuất NCC (đơn vị)'),
  ('FAD_SUPPLIER', 'Mua sắm - Rà soát NCC (FAD)')
ON CONFLICT (code) DO NOTHING;
UPDATE roles SET name = 'Ngân sách - Lập, đề xuất (TPNV)' WHERE code = 'REQUESTER';
UPDATE roles SET name = 'Ngân sách - Rà soát đơn vị (GĐNV)' WHERE code = 'BUDGET_OWNER';
UPDATE roles SET name = 'Ngân sách - Ký duyệt Khối (GĐĐH)' WHERE code = 'GROUP_DIRECTOR';
UPDATE roles SET name = 'Ngân sách - Rà soát (FAD)' WHERE code = 'FAD_BUDGET';
UPDATE roles SET name = 'Tờ trình - Rà soát (FAD)' WHERE code = 'FAD_CHECKER_1';
UPDATE roles SET name = 'Hợp đồng - Rà soát tài chính (FAD)' WHERE code = 'FAD_ACCOUNTANT';
UPDATE roles SET name = 'Hợp đồng - Rà soát pháp lý' WHERE code = 'LEGAL_REVIEWER';
UPDATE roles SET name = 'Mua sắm - Chuyên viên (BMS)' WHERE code = 'BMS_OFFICER';
UPDATE roles SET name = 'Mua sắm - Phê duyệt (BMS)' WHERE code = 'BMS_MANAGER';
UPDATE roles SET active = true WHERE code IN ('REQUESTER', 'BUDGET_OWNER', 'GROUP_DIRECTOR', 'FAD_BUDGET', 'FAD_BUDGET_APPROVER', 'SUBMISSION_REQUESTER', 'FAD_CHECKER_1', 'SUBMISSION_CONFIRMER', 'CONTRACT_REQUESTER', 'FAD_ACCOUNTANT', 'LEGAL_REVIEWER', 'CONTRACT_CONFIRMER', 'PURCHASE_REQUESTER', 'BMS_OFFICER', 'BMS_MANAGER', 'FAD_SUPPLIER');

UPDATE roles SET read_all = true, write_all = true WHERE code = 'FAD_BUDGET_APPROVER';
UPDATE roles SET read_all = true WHERE code IN ('SUBMISSION_CONFIRMER', 'CONTRACT_CONFIRMER');
UPDATE roles SET read_all = f.read_all, write_all = f.write_all
  FROM (SELECT read_all, write_all FROM roles WHERE code = 'FAD_ACCOUNTANT') f WHERE code = 'FAD_SUPPLIER';

-- Ai đang gửi được hồ sơ thì gửi được cả tờ trình và hợp đồng; vai trò tự tạo cũng vậy.
INSERT INTO user_roles (user_id, role_code)
  SELECT DISTINCT ur.user_id, r.code FROM user_roles ur
  JOIN role_permissions p ON p.role_code = ur.role_code AND p.permission_code = 'review.submit'
  CROSS JOIN (VALUES ('SUBMISSION_REQUESTER'), ('CONTRACT_REQUESTER')) AS r(code)
  ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_code, permission_code)
  SELECT role_code, 'review.submit_contract' FROM role_permissions WHERE permission_code = 'review.submit'
  ON CONFLICT DO NOTHING;

INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'PURCHASE_REQUESTER' FROM user_roles WHERE role_code = 'REQUESTER' ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'PURCHASE_REQUESTER' FROM user_roles WHERE role_code = 'BUDGET_OWNER' ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'FAD_BUDGET_APPROVER' FROM user_roles WHERE role_code = 'FAD_BUDGET' ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'SUBMISSION_CONFIRMER' FROM user_roles WHERE role_code = 'FAD_BUDGET' ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'CONTRACT_CONFIRMER' FROM user_roles WHERE role_code = 'FAD_BUDGET' ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'FAD_SUPPLIER' FROM user_roles WHERE role_code = 'FAD_BUDGET' ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'PURCHASE_REQUESTER' FROM user_roles WHERE role_code = 'FAD_BUDGET' ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'FAD_SUPPLIER' FROM user_roles WHERE role_code = 'FAD_ACCOUNTANT' ON CONFLICT DO NOTHING;

DELETE FROM role_permissions WHERE role_code IN ('REQUESTER', 'BUDGET_OWNER', 'GROUP_DIRECTOR', 'FAD_BUDGET', 'FAD_BUDGET_APPROVER', 'SUBMISSION_REQUESTER', 'FAD_CHECKER_1', 'SUBMISSION_CONFIRMER', 'CONTRACT_REQUESTER', 'FAD_ACCOUNTANT', 'LEGAL_REVIEWER', 'CONTRACT_CONFIRMER', 'PURCHASE_REQUESTER', 'BMS_OFFICER', 'BMS_MANAGER', 'FAD_SUPPLIER');
INSERT INTO role_permissions (role_code, permission_code)
SELECT r, p FROM (VALUES
  ('REQUESTER', ARRAY['budget_plan.view','budget_plan.edit','budget_adjustment.view','budget_adjustment.create']),
  ('BUDGET_OWNER', ARRAY['budget_plan.view','budget_plan.approve','budget_adjustment.view','budget_adjustment.create','budget_adjustment.approve','budget_control.view']),
  ('GROUP_DIRECTOR', ARRAY['budget_plan.view','budget_plan.approve','budget_control.view','supplier_list.view']),
  ('FAD_BUDGET', ARRAY['budget_plan.view','budget_plan.edit','budget_plan.import','budget_plan.approve','budget_adjustment.view','budget_adjustment.create','budget_control.view','budget_ledger.view','budget_ledger.post','catalog.manage','currency.manage']),
  ('FAD_BUDGET_APPROVER', ARRAY['budget_plan.view','budget_plan.apply','budget_adjustment.view','budget_adjustment.approve','budget_control.view','budget_ledger.view']),
  ('SUBMISSION_REQUESTER', ARRAY['review.submit']),
  ('FAD_CHECKER_1', ARRAY['review.finance']),
  ('SUBMISSION_CONFIRMER', ARRAY['review.confirm','budget_control.view']),
  ('CONTRACT_REQUESTER', ARRAY['review.submit_contract']),
  ('FAD_ACCOUNTANT', ARRAY['review.finance']),
  ('LEGAL_REVIEWER', ARRAY['review.legal']),
  ('CONTRACT_CONFIRMER', ARRAY['review.confirm_contract']),
  ('PURCHASE_REQUESTER', ARRAY['supplier.view','supplier_list.view','supplier_list.manage']),
  ('BMS_OFFICER', ARRAY['supplier.view','supplier.create','supplier_list.view','supplier_evaluation.view','supplier_eval.manage']),
  ('BMS_MANAGER', ARRAY['supplier.view','supplier.approve','supplier_group.manage','supplier_list.view','supplier_evaluation.view','supplier_eval.manage','supplier_evaluation.approve']),
  ('FAD_SUPPLIER', ARRAY['supplier.view','supplier.approve','supplier_list.view','supplier_eval.fad','supplier_evaluation.view'])
) AS m(r, list) CROSS JOIN LATERAL unnest(m.list) AS p;

-- Duyệt điều chỉnh chuyển sang vai trò Phê duyệt ngân sách, duyệt nhà cung cấp của FAD sang vai trò Rà soát NCC.
INSERT INTO approval_limits (role_code, entity_type, max_amount)
  SELECT 'FAD_BUDGET_APPROVER', entity_type, max_amount FROM approval_limits WHERE role_code = 'FAD_BUDGET' AND entity_type = 'budget_adjustment'
  ON CONFLICT DO NOTHING;
INSERT INTO approval_limits (role_code, entity_type, max_amount)
  SELECT 'FAD_SUPPLIER', entity_type, max_amount FROM approval_limits WHERE role_code = 'FAD_ACCOUNTANT' AND entity_type = 'supplier'
  ON CONFLICT DO NOTHING;
INSERT INTO delegations (from_user, to_user, role_code, starts_at, ends_at, reason)
  SELECT from_user, to_user, CASE role_code WHEN 'FAD_BUDGET' THEN 'FAD_BUDGET_APPROVER' ELSE 'FAD_SUPPLIER' END, starts_at, ends_at, reason
  FROM delegations WHERE revoked_at IS NULL AND ends_at > now() AND role_code IN ('FAD_BUDGET', 'FAD_ACCOUNTANT');
UPDATE workflows SET steps = replace(steps::text, '"FAD_BUDGET"', '"FAD_BUDGET_APPROVER"')::jsonb WHERE entity_type = 'budget_adjustment';
UPDATE workflows SET steps = replace(steps::text, '"FAD_ACCOUNTANT"', '"FAD_SUPPLIER"')::jsonb WHERE entity_type = 'supplier';
UPDATE budget_adjustments SET flow = replace(flow::text, '"FAD_BUDGET"', '"FAD_BUDGET_APPROVER"')::jsonb WHERE status = 'PENDING' AND flow IS NOT NULL;
UPDATE suppliers SET flow = replace(flow::text, '"FAD_ACCOUNTANT"', '"FAD_SUPPLIER"')::jsonb WHERE status = 'PENDING' AND flow IS NOT NULL;
