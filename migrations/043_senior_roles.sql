-- Vai trò phê duyệt cấp cao. Mỗi vai chỉ ghi được quyết định của cấp mình; mã vai trò trùng mã cấp của gói trình.
INSERT INTO roles (code, name) VALUES
  ('CEO', 'Ngân sách - Tổng Giám đốc (CEO)'),
  ('BOARD', 'Ngân sách - Hội đồng quản trị (HĐQT)'),
  ('AGM', 'Ngân sách - Đại hội cổ đông (ĐHĐCĐ)')
ON CONFLICT (code) DO NOTHING;
UPDATE roles SET active = true, read_all = true WHERE code IN ('CEO','BOARD','AGM');

INSERT INTO role_permissions (role_code, permission_code)
  SELECT r, p FROM unnest(ARRAY['CEO','BOARD','AGM']) AS r,
                   unnest(ARRAY['budget_plan.view','budget_control.view','budget_package.decide']) AS p
  ON CONFLICT DO NOTHING;
