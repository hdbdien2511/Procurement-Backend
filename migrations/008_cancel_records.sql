-- ADMIN hủy hồ sơ lỗi chưa duyệt xong. Hồ sơ vẫn giữ lại để tra cứu (BR-12).

ALTER TABLE budget_plans DROP CONSTRAINT budget_plans_status_check;
ALTER TABLE budget_plans ADD CONSTRAINT budget_plans_status_check
  CHECK (status IN ('DRAFT','PENDING','ACTIVE','RETURNED','CANCELLED'));
ALTER TABLE budget_adjustments DROP CONSTRAINT budget_adjustments_status_check;
ALTER TABLE budget_adjustments ADD CONSTRAINT budget_adjustments_status_check
  CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED'));
ALTER TABLE suppliers DROP CONSTRAINT suppliers_status_check;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_status_check
  CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED'));
ALTER TABLE supplier_evaluations DROP CONSTRAINT supplier_evaluations_status_check;
ALTER TABLE supplier_evaluations ADD CONSTRAINT supplier_evaluations_status_check
  CHECK (status IN ('OPEN','PENDING','APPROVED','REJECTED','CANCELLED'));

ALTER TABLE approvals DROP CONSTRAINT approvals_decision_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_decision_check
  CHECK (decision IN ('APPROVE','RETURN','REJECT','CANCEL'));

-- Hồ sơ đã hủy không giữ chỗ: lập lại được phiếu cùng Khối/năm, NCC cùng mã số thuế, đợt đánh giá cùng năm.
ALTER TABLE budget_plans DROP CONSTRAINT budget_plans_year_division_key;
CREATE UNIQUE INDEX budget_plans_year_division ON budget_plans (year, division) WHERE status <> 'CANCELLED';
ALTER TABLE suppliers DROP CONSTRAINT suppliers_tax_code_key;
CREATE UNIQUE INDEX suppliers_tax_code ON suppliers (tax_code) WHERE status <> 'CANCELLED';
DROP INDEX supplier_evaluations_annual;
CREATE UNIQUE INDEX supplier_evaluations_annual ON supplier_evaluations (supplier_id, year)
  WHERE type = 'ANNUAL' AND status NOT IN ('REJECTED','CANCELLED');
