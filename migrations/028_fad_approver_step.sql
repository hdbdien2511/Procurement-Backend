-- Người phê duyệt của FAD được làm một bước duyệt trong luồng ngân sách.
INSERT INTO role_permissions (role_code, permission_code)
SELECT code, 'budget_plan.approve' FROM roles WHERE code = 'FAD_BUDGET_APPROVER'
ON CONFLICT DO NOTHING;
