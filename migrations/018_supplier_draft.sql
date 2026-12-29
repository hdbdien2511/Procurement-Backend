-- NCC nạp từ Excel chưa có MST, địa chỉ, tài khoản: lưu Nháp, bổ sung đủ rồi mới gửi duyệt (BR-04).
ALTER TABLE suppliers
  ALTER COLUMN tax_code DROP NOT NULL,
  ALTER COLUMN address DROP NOT NULL,
  ALTER COLUMN bank_name DROP NOT NULL,
  ALTER COLUMN bank_account DROP NOT NULL;
ALTER TABLE suppliers DROP CONSTRAINT suppliers_status_check;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_status_check
  CHECK (status IN ('DRAFT','PENDING','APPROVED','REJECTED','CANCELLED'));
ALTER TABLE suppliers ADD CONSTRAINT suppliers_complete CHECK (
  status IN ('DRAFT','CANCELLED')
  OR (tax_code IS NOT NULL AND address IS NOT NULL AND bank_name IS NOT NULL AND bank_account IS NOT NULL));
