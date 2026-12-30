-- Gộp vai Phê duyệt ngân sách (FAD_BUDGET_APPROVER) vào FAD_BUDGET (chủ dự án chốt 2026-12-30).
-- Người giữ một trong hai vai có đủ quyền của cả hai. Cấm tự duyệt trên luồng hệ thống vẫn áp dụng. Sao lưu trước khi chạy.

UPDATE roles SET name = 'Ngân sách - FAD', active = true, read_all = true, write_all = true WHERE code = 'FAD_BUDGET';

INSERT INTO role_permissions (role_code, permission_code)
  SELECT 'FAD_BUDGET', permission_code FROM role_permissions WHERE role_code = 'FAD_BUDGET_APPROVER'
  ON CONFLICT DO NOTHING;
INSERT INTO user_roles (user_id, role_code)
  SELECT user_id, 'FAD_BUDGET' FROM user_roles WHERE role_code = 'FAD_BUDGET_APPROVER'
  ON CONFLICT DO NOTHING;

-- Hạn mức duyệt điều chỉnh đang hiệu lực là của vai Phê duyệt; bản còn lại ở FAD_BUDGET là bản cũ trước 026.
DELETE FROM approval_limits WHERE role_code = 'FAD_BUDGET' AND entity_type = 'budget_adjustment';
INSERT INTO approval_limits (role_code, entity_type, max_amount)
  SELECT 'FAD_BUDGET', entity_type, max_amount FROM approval_limits WHERE role_code = 'FAD_BUDGET_APPROVER'
  ON CONFLICT DO NOTHING;
DELETE FROM approval_limits WHERE role_code = 'FAD_BUDGET_APPROVER';

UPDATE delegations SET role_code = 'FAD_BUDGET' WHERE role_code = 'FAD_BUDGET_APPROVER';

-- Mẫu luồng và hồ sơ đang chờ. Lịch sử duyệt (approvals) giữ nguyên mã vai cũ.
UPDATE workflows SET steps = replace(steps::text, '"FAD_BUDGET_APPROVER"', '"FAD_BUDGET"')::jsonb,
  options = replace(options::text, '"FAD_BUDGET_APPROVER"', '"FAD_BUDGET"')::jsonb;
UPDATE budget_plans SET flow = replace(flow::text, '"FAD_BUDGET_APPROVER"', '"FAD_BUDGET"')::jsonb,
  options = replace(options::text, '"FAD_BUDGET_APPROVER"', '"FAD_BUDGET"')::jsonb
  WHERE status IN ('PENDING', 'CHO_KY', 'RETURNED');
UPDATE budget_adjustments SET flow = replace(flow::text, '"FAD_BUDGET_APPROVER"', '"FAD_BUDGET"')::jsonb WHERE status = 'PENDING';

DELETE FROM user_roles WHERE role_code = 'FAD_BUDGET_APPROVER';
DELETE FROM role_permissions WHERE role_code = 'FAD_BUDGET_APPROVER';
UPDATE roles SET active = false WHERE code = 'FAD_BUDGET_APPROVER';
