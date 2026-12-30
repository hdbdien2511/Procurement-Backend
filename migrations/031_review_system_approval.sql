-- Tờ trình, hợp đồng, phụ lục chọn được "Duyệt trên hệ thống" thay cho đính bản ký. Chỉ thêm, không sửa dữ liệu cũ.
ALTER TABLE review_cases DROP CONSTRAINT review_cases_status_check;
ALTER TABLE review_cases ADD CONSTRAINT review_cases_status_check
  CHECK (status IN ('MOI_NHAN','DANG_REVIEW','CHO_BO_SUNG','DAT_YEU_CAU','CHO_DUYET','TU_CHOI','DA_HUY','DA_GOP','DA_KY_DUYET','KHONG_DUYET'));
-- Chụp lại các bước khi hồ sơ đạt rà soát, đổi luồng sau đó không ảnh hưởng hồ sơ đang chờ duyệt.
ALTER TABLE review_cases
  ADD COLUMN flow jsonb,
  ADD COLUMN step_index integer NOT NULL DEFAULT 0;

ALTER TABLE workflows DROP CONSTRAINT workflows_entity_type_check;
ALTER TABLE workflows ADD CONSTRAINT workflows_entity_type_check
  CHECK (entity_type IN ('budget_plan','budget_adjustment','supplier','supplier_evaluation','to_trinh','hop_dong','phu_luc'));

INSERT INTO role_permissions (role_code, permission_code)
  SELECT r.code, p FROM roles r CROSS JOIN (VALUES ('review_case.view'), ('review_case.approve')) AS v(p)
  WHERE r.code IN ('SUBMISSION_CONFIRMER','CONTRACT_CONFIRMER','BUDGET_OWNER','GROUP_DIRECTOR','APPROVER','EXECUTIVE')
  ON CONFLICT DO NOTHING;
