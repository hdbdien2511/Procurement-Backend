-- Trường thống kê hợp đồng: người đại diện ký, loại đối tác, hình thức, nội dung, mã L8, L10.
ALTER TABLE contract_records
  ADD COLUMN signer_hsc text,
  ADD COLUMN signer_partner text,
  ADD COLUMN party_type text CHECK (party_type IN ('ORG','PERSON')),
  ADD COLUMN form text CHECK (form IN ('NGUYEN_TAC','TRON_GOI','DON_GIA','DICH_VU_KY','THUE','KHAC')),
  ADD COLUMN content text,
  ADD COLUMN l8_codes text[] NOT NULL DEFAULT '{}',
  ADD COLUMN l10_codes text[] NOT NULL DEFAULT '{}',
  ADD COLUMN reviewed_outside boolean NOT NULL DEFAULT false;

-- Thêm người ký và mã ngân sách (của hồ sơ, không có thì của tờ trình nguồn) vào cuối view.
CREATE OR REPLACE VIEW public_review_contracts AS
  SELECT k.id, k.code, k.title, k.doc_type, k.status, k.division, k.supplier_name, k.amount, k.currency, k.signed_amount,
         k.signed_date, k.document_no, k.round, k.source_case_id, k.created_at, k.confirmed_at, k.updated_at,
         EXISTS (SELECT 1 FROM review_parts p WHERE p.case_id = k.id AND p.status IN ('CHO_NHAN','DANG_XEM') AND p.due_at < now()) AS overdue,
         k.signed_by AS signer, COALESCE(k.budget_code, (SELECT s.budget_code FROM review_cases s WHERE s.id = k.source_case_id)) AS budget_code
  FROM review_cases k
  WHERE k.doc_type IN ('HOP_DONG','PHU_LUC') AND k.status NOT IN ('DA_HUY','DA_GOP');
