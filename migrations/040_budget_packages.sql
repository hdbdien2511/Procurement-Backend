-- Ngân sách v1.1, đợt D và E: gói trình CEO → HĐQT → ĐHĐCĐ có bằng chứng; áp dụng theo gói đã được ĐHĐCĐ duyệt.
CREATE TABLE budget_packages (
  id serial PRIMARY KEY,
  year int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  version int NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  level text NOT NULL DEFAULT 'CEO' CHECK (level IN ('CEO','BOARD','AGM')),
  total numeric(18,2) NOT NULL,
  -- Số liệu chụp lúc lập gói: [{planId, division, total, lines}].
  snapshot jsonb NOT NULL,
  missing_reason text,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  UNIQUE (year, version)
);
CREATE UNIQUE INDEX budget_packages_pending ON budget_packages (year) WHERE status = 'PENDING';

-- Chỉ ghi thêm, không sửa, không xóa.
CREATE TABLE budget_package_decisions (
  id serial PRIMARY KEY,
  package_id int NOT NULL REFERENCES budget_packages(id),
  level text NOT NULL CHECK (level IN ('CEO','BOARD','AGM')),
  decision text NOT NULL CHECK (decision IN ('APPROVE','REJECT')),
  document_no text NOT NULL,
  document_date date NOT NULL,
  reason text,
  return_to text CHECK (return_to IN ('FAD','DIVISION')),
  divisions text[],
  recorded_by int NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE budget_attachments ADD COLUMN package_id int REFERENCES budget_packages(id);

INSERT INTO role_permissions (role_code, permission_code)
  SELECT r.code, p FROM roles r CROSS JOIN (VALUES ('budget_package.manage'), ('budget_package.decide')) AS v(p)
  WHERE r.code = 'FAD_BUDGET'
  ON CONFLICT DO NOTHING;

-- Lịch sử duyệt ghi thêm việc FAD điều chỉnh số.
ALTER TABLE approvals DROP CONSTRAINT approvals_decision_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_decision_check
  CHECK (decision IN ('APPROVE','RETURN','REJECT','CANCEL','EXTERNAL_RECORD','EXTERNAL_CONFIRM','EXTERNAL_REJECT','ADJUST'));
