-- Phiếu dự toán bị từ chối ở bước duyệt. Phiếu bị từ chối được thay bằng phiếu mới như phiếu bị trả lại.
ALTER TABLE budget_plans DROP CONSTRAINT budget_plans_status_check;
ALTER TABLE budget_plans ADD CONSTRAINT budget_plans_status_check
  CHECK (status IN ('DRAFT','PENDING','CHO_KY','APPROVED','ACTIVE','RETURNED','REJECTED','CANCELLED'));
