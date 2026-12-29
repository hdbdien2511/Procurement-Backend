-- Vai trò ngân sách theo tổ chức thực tế: TPNV lập, GĐNV review, FAD review, GĐĐH Khối phê duyệt (Khối không có GĐĐH thì bỏ qua).
UPDATE roles SET name = 'Trưởng phòng Nghiệp vụ (TPNV)' WHERE code = 'REQUESTER';
UPDATE roles SET name = 'Giám đốc Nghiệp vụ (GĐNV)' WHERE code = 'BUDGET_OWNER';
UPDATE roles SET name = 'Tài chính Kế toán - Ngân sách (FAD)' WHERE code = 'FAD_BUDGET';
UPDATE roles SET name = 'Tài chính Kế toán - Kiểm soát 1 (FAD)' WHERE code = 'FAD_CHECKER_1';
UPDATE roles SET name = 'Tài chính Kế toán - Kế toán (FAD)' WHERE code = 'FAD_ACCOUNTANT';
UPDATE roles SET name = 'Chuyên viên Mua sắm (BMS)' WHERE code = 'BMS_OFFICER';
UPDATE roles SET name = 'Quản lý Mua sắm (BMS)' WHERE code = 'BMS_MANAGER';

INSERT INTO roles (code, name) VALUES ('GROUP_DIRECTOR', 'Giám đốc Điều hành Khối (GĐĐH)')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT 'GROUP_DIRECTOR', p
FROM unnest(ARRAY['budget_plan.view','budget_plan.approve','budget_control.view','supplier_list.view']) AS p
ON CONFLICT DO NOTHING;

-- Ngừng dùng vai trò trùng hoặc chưa có quyền. Vai trò còn người giữ hoặc còn nằm trong luồng duyệt thì giữ nguyên.
UPDATE roles r SET active = false
WHERE r.code IN ('EXECUTIVE', 'FAD_CHECKER_2', 'FAD_TREASURY', 'DOMAIN_EXPERT')
  AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.role_code = r.code)
  AND NOT EXISTS (SELECT 1 FROM workflows w, jsonb_array_elements(w.steps) AS s(step) WHERE s.step->>'role' = r.code);

-- Bỏ mẫu mặc định cũ của phiếu dự toán để dùng luồng mặc định mới trong mã. Mẫu riêng theo Khối, Phòng giữ nguyên.
DELETE FROM workflows WHERE entity_type = 'budget_plan' AND scope_type = 'DEFAULT';
