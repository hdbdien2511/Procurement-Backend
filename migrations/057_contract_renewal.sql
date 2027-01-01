-- Điều khoản tự gia hạn: app đọc bản Word đã ký, đánh dấu hợp đồng; FAD và Pháp chế rà soát mỗi năm.
ALTER TABLE contract_records ADD COLUMN renewal_clause text;
-- Để trống nghĩa là app tự ghi nhận.
ALTER TABLE contract_records ALTER COLUMN updated_by DROP NOT NULL;

CREATE TABLE contract_scans (
  case_id int PRIMARY KEY REFERENCES review_cases(id),
  result text NOT NULL CHECK (result IN ('AUTO_RENEW','NONE','UNREADABLE')),
  scanned_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contract_annual_reviews (
  record_id int NOT NULL REFERENCES contract_records(id) ON DELETE CASCADE,
  cycle date NOT NULL,
  side text NOT NULL CHECK (side IN ('FAD','LEGAL')),
  decision text NOT NULL CHECK (decision IN ('KEEP','RENEGOTIATE','TERMINATE')),
  note text,
  reviewed_by int NOT NULL REFERENCES users(id),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, cycle, side)
);
