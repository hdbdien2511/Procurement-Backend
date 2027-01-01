-- Quyền sửa sau khi khóa kỳ. FAD_BUDGET được cấp sẵn; ADMIN có sẵn trong mã.
INSERT INTO role_permissions (role_code, permission_code)
  SELECT code, 'budget_locked.edit' FROM roles WHERE code = 'FAD_BUDGET'
ON CONFLICT DO NOTHING;
