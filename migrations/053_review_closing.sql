-- Đợt B: chốt bản thống nhất, tự trình duyệt (P-13), vòng đàm phán với nhà cung cấp, tóm tắt 1 trang.
ALTER TABLE review_cases DROP CONSTRAINT review_cases_status_check;
ALTER TABLE review_cases ADD CONSTRAINT review_cases_status_check
  CHECK (status IN ('MOI_NHAN','DANG_REVIEW','CHO_BO_SUNG','CHO_CHOT','CHO_VENDOR','DAT_YEU_CAU','CHO_DUYET','TU_CHOI','DA_HUY','DA_GOP','DA_KY_DUYET','KHONG_DUYET','HOAN_TAT'));
ALTER TABLE review_cases
  ADD COLUMN baseline_file_id int REFERENCES review_files(id),
  ADD COLUMN baseline_by int REFERENCES users(id),
  ADD COLUMN baseline_at timestamptz,
  ADD COLUMN summary jsonb;
ALTER TABLE review_parts ADD COLUMN baseline_confirmed boolean NOT NULL DEFAULT false;

CREATE TABLE review_exports (
  id serial PRIMARY KEY,
  case_id int NOT NULL REFERENCES review_cases(id),
  round int NOT NULL,
  file_id int NOT NULL REFERENCES review_files(id),
  name text NOT NULL,
  sha256 text NOT NULL,
  object_key text NOT NULL,
  exported_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_exports_case ON review_exports (case_id);
