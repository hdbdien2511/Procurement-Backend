-- Chủ dự án yêu cầu (2026-12-29): xóa hẳn 5 tài khoản giả và Phòng ban giả IT, KD, kể cả dữ liệu do chúng tạo.
-- Không hoàn tác được: sao lưu cơ sở dữ liệu trước khi chạy. Nhật ký truy vết (audit_log) giữ nguyên.

ALTER TABLE budget_ledger DISABLE TRIGGER budget_ledger_append_only;
ALTER TABLE review_files DISABLE TRIGGER review_files_no_delete;
ALTER TABLE review_messages DISABLE TRIGGER review_messages_no_delete;
ALTER TABLE review_decisions DISABLE TRIGGER review_decisions_no_delete;

DO $$
DECLARE
  ids int[];
  divs text[] := ARRAY['IT','KD'];
  plans int[];
  lines int[];
  adjs int[];
  sups int[];
  evals int[];
  cases int[];
BEGIN
  SELECT COALESCE(array_agg(id), '{}') INTO ids FROM users
    WHERE username IN ('req_it','req_kd','owner_it','owner_kd','fad_budget');
  SELECT COALESCE(array_agg(id), '{}') INTO plans FROM budget_plans
    WHERE created_by = ANY(ids) OR division = ANY(divs);
  SELECT COALESCE(array_agg(id), '{}') INTO lines FROM budget_lines WHERE plan_id = ANY(plans);
  SELECT COALESCE(array_agg(id), '{}') INTO adjs FROM budget_adjustments
    WHERE created_by = ANY(ids) OR source_line_id = ANY(lines) OR target_line_id = ANY(lines);
  SELECT COALESCE(array_agg(id), '{}') INTO sups FROM suppliers WHERE created_by = ANY(ids);
  SELECT COALESCE(array_agg(id), '{}') INTO evals FROM supplier_evaluations
    WHERE created_by = ANY(ids) OR supplier_id = ANY(sups);
  SELECT COALESCE(array_agg(id), '{}') INTO cases FROM review_cases WHERE requester_id = ANY(ids);

  -- Ngân sách. Điều chỉnh bị xóa thì xóa cả hai đầu bút toán để số dư không lệch.
  DELETE FROM budget_ledger
    WHERE line_id = ANY(lines) OR (ref_type = 'budget_adjustment' AND ref_id = ANY(adjs::text[]));
  UPDATE budget_ledger SET created_by = NULL WHERE created_by = ANY(ids);
  DELETE FROM approvals WHERE actor_id = ANY(ids)
    OR (entity_type = 'budget_plan' AND entity_id = ANY(plans))
    OR (entity_type = 'budget_adjustment' AND entity_id = ANY(adjs))
    OR (entity_type = 'supplier' AND entity_id = ANY(sups))
    OR (entity_type = 'supplier_evaluation' AND entity_id = ANY(evals));
  UPDATE approvals SET on_behalf_of = NULL WHERE on_behalf_of = ANY(ids);
  DELETE FROM budget_adjustments WHERE id = ANY(adjs);
  UPDATE budget_adjustments SET decided_by = NULL WHERE decided_by = ANY(ids);
  DELETE FROM budget_applications WHERE applied_by = ANY(ids);
  DELETE FROM budget_plan_versions WHERE created_by = ANY(ids);
  DELETE FROM budget_plans WHERE id = ANY(plans);

  -- Nhà cung cấp
  DELETE FROM evaluation_raters WHERE user_id = ANY(ids);
  DELETE FROM supplier_evaluations WHERE id = ANY(evals);
  UPDATE supplier_evaluations SET submitted_by = NULL WHERE submitted_by = ANY(ids);
  UPDATE supplier_evaluations SET decided_by = NULL WHERE decided_by = ANY(ids);
  UPDATE supplier_evaluations SET fad_by = NULL WHERE fad_by = ANY(ids);
  DELETE FROM supplier_divisions
    WHERE created_by = ANY(ids) OR supplier_id = ANY(sups) OR division = ANY(divs);
  UPDATE supplier_divisions SET updated_by = NULL WHERE updated_by = ANY(ids);
  DELETE FROM suppliers WHERE id = ANY(sups);
  UPDATE suppliers SET decided_by = NULL WHERE decided_by = ANY(ids);

  -- Rà soát hồ sơ
  DELETE FROM review_mail_inbound WHERE case_id = ANY(cases);
  DELETE FROM review_mail_outbox WHERE case_id = ANY(cases) OR to_user = ANY(ids);
  DELETE FROM review_decisions WHERE case_id = ANY(cases) OR decided_by = ANY(ids);
  DELETE FROM review_messages WHERE case_id = ANY(cases);
  UPDATE review_messages SET author_id = NULL WHERE author_id = ANY(ids);
  DELETE FROM review_files WHERE case_id = ANY(cases);
  UPDATE review_files SET uploaded_by = NULL WHERE uploaded_by = ANY(ids);
  DELETE FROM review_parts WHERE case_id = ANY(cases);
  UPDATE review_parts SET assignee_id = NULL WHERE assignee_id = ANY(ids);
  UPDATE review_cases SET merged_into = NULL WHERE merged_into = ANY(cases);
  DELETE FROM review_cases WHERE id = ANY(cases);
  UPDATE review_cases SET division = NULL WHERE division = ANY(divs);
  UPDATE review_templates SET updated_by = NULL WHERE updated_by = ANY(ids);
  UPDATE review_mail_settings SET updated_by = NULL WHERE updated_by = ANY(ids);

  -- Cấu hình, thông báo, báo lỗi, ủy quyền
  UPDATE workflows SET updated_by = NULL WHERE updated_by = ANY(ids);
  DELETE FROM workflows WHERE scope_type = 'DIVISION' AND scope_value = ANY(divs);
  DELETE FROM announcements WHERE created_by = ANY(ids);
  UPDATE feedback_events SET actor_id = NULL WHERE actor_id = ANY(ids);
  DELETE FROM feedback WHERE created_by = ANY(ids);
  DELETE FROM delegations WHERE from_user = ANY(ids) OR to_user = ANY(ids);
  UPDATE delegations SET revoked_by = NULL WHERE revoked_by = ANY(ids);

  DELETE FROM users WHERE id = ANY(ids);
  DELETE FROM user_scopes WHERE division = ANY(divs);
  UPDATE users SET department = NULL WHERE department = ANY(divs);
  DELETE FROM divisions WHERE code = ANY(divs);
END $$;

ALTER TABLE budget_ledger ENABLE TRIGGER budget_ledger_append_only;
ALTER TABLE review_files ENABLE TRIGGER review_files_no_delete;
ALTER TABLE review_messages ENABLE TRIGGER review_messages_no_delete;
ALTER TABLE review_decisions ENABLE TRIGGER review_decisions_no_delete;
