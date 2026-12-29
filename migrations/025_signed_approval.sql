-- Phê duyệt bằng bản ký: hồ sơ rà soát và phiếu ngân sách. Chỉ thêm, không sửa dữ liệu cũ.
ALTER TABLE review_cases DROP CONSTRAINT review_cases_status_check;
ALTER TABLE review_cases ADD CONSTRAINT review_cases_status_check
  CHECK (status IN ('MOI_NHAN','DANG_REVIEW','CHO_BO_SUNG','DAT_YEU_CAU','TU_CHOI','DA_HUY','DA_GOP','DA_KY_DUYET','KHONG_DUYET'));
ALTER TABLE review_cases
  ADD COLUMN signed_by text,
  ADD COLUMN signed_date date,
  ADD COLUMN document_no text,
  ADD COLUMN signed_amount numeric(18,2),
  ADD COLUMN confirmed_by integer REFERENCES users(id),
  ADD COLUMN confirmed_at timestamptz;
ALTER TABLE review_files DROP CONSTRAINT review_files_kind_check;
ALTER TABLE review_files ADD CONSTRAINT review_files_kind_check CHECK (kind IN ('REQUESTER','REVIEWER','SIGNED'));

ALTER TABLE budget_plans DROP CONSTRAINT budget_plans_status_check;
ALTER TABLE budget_plans ADD CONSTRAINT budget_plans_status_check
  CHECK (status IN ('DRAFT','PENDING','CHO_KY','APPROVED','ACTIVE','RETURNED','CANCELLED'));
ALTER TABLE budget_plans
  ADD COLUMN signed_by text,
  ADD COLUMN signed_date date,
  ADD COLUMN document_no text,
  ADD COLUMN confirmed_by integer REFERENCES users(id),
  ADD COLUMN signed_round integer NOT NULL DEFAULT 1;
CREATE TABLE budget_signed_files (
  id serial PRIMARY KEY,
  plan_id integer NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
  round integer NOT NULL,
  name text NOT NULL,
  sha256 text NOT NULL,
  size integer NOT NULL,
  mime text NOT NULL,
  object_key text NOT NULL,
  scan_status text NOT NULL,
  uploaded_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX budget_signed_files_plan_idx ON budget_signed_files(plan_id);

INSERT INTO role_permissions (role_code, permission_code)
  SELECT code, 'review.confirm' FROM roles WHERE code = 'FAD_BUDGET'
  ON CONFLICT DO NOTHING;
