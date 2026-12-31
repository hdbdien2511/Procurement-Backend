-- Bản nháp của FAD: phiếu chuẩn bị trước khi phát hành, Phòng ban chưa thấy.
ALTER TABLE budget_plans ADD COLUMN fad_draft boolean NOT NULL DEFAULT false;

-- FAD cần quyền lập phiếu để điền số trong bản nháp.
INSERT INTO role_permissions (role_code, permission_code)
  SELECT code, 'budget_plan.edit' FROM roles WHERE code = 'FAD_BUDGET'
  ON CONFLICT DO NOTHING;
