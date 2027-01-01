-- Đính chính dữ liệu bước trước từ bước sau: lưu giá trị cũ, mới, người sửa, lý do, người duyệt. Hồ sơ đã duyệt giữ nguyên.
CREATE TABLE contract_corrections (
  id serial PRIMARY KEY,
  record_id int NOT NULL REFERENCES contract_records(id) ON DELETE CASCADE,
  field text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  reason text,
  status text NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','APPLIED')),
  requested_by int NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by int REFERENCES users(id),
  decided_at timestamptz,
  decision_note text
);
CREATE INDEX contract_corrections_record ON contract_corrections (record_id);

CREATE OR REPLACE VIEW public_review_contracts AS
  SELECT k.id, k.code, k.title, k.doc_type, k.status, k.division, k.supplier_name, k.amount, k.currency, k.signed_amount,
         k.signed_date, k.document_no, k.round, k.source_case_id, k.created_at, k.confirmed_at, k.updated_at,
         EXISTS (SELECT 1 FROM review_parts p WHERE p.case_id = k.id AND p.status IN ('CHO_NHAN','DANG_XEM') AND p.due_at < now()) AS overdue,
         k.signed_by AS signer, COALESCE(k.budget_code, (SELECT s.budget_code FROM review_cases s WHERE s.id = k.source_case_id)) AS budget_code,
         k.requester_id
  FROM review_cases k
  WHERE k.doc_type IN ('HOP_DONG','PHU_LUC') AND k.status NOT IN ('DA_HUY','DA_GOP');

-- Để trang hồ sơ hợp đồng và tờ trình nguồn hiện lại các đính chính từ bước theo dõi hợp đồng.
CREATE VIEW public_contract_corrections AS
  SELECT x.id, r.case_id, k.source_case_id, r.number, x.field, x.old_value, x.new_value, x.reason, x.status,
         x.requested_at, x.decided_at, a.full_name AS requested_name, b.full_name AS decided_name
  FROM contract_corrections x
  JOIN contract_records r ON r.id = x.record_id
  JOIN public_review_contracts k ON k.id = r.case_id
  LEFT JOIN public_users a ON a.id = x.requested_by
  LEFT JOIN public_users b ON b.id = x.decided_by
  WHERE x.status <> 'REJECTED';
