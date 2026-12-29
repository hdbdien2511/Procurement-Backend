-- QT-03: cổng tiếp nhận và rà soát Tờ trình, Hợp đồng. Module review sở hữu các bảng review_*.

ALTER TABLE users ADD COLUMN email text;
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE review_counters (
  year int PRIMARY KEY,
  last_no int NOT NULL
);

CREATE TABLE review_cases (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  doc_type text CHECK (doc_type IN ('TO_TRINH','HOP_DONG','PHU_LUC')),
  title text NOT NULL,
  status text NOT NULL DEFAULT 'MOI_NHAN'
    CHECK (status IN ('MOI_NHAN','DANG_REVIEW','CHO_BO_SUNG','DAT_YEU_CAU','TU_CHOI','DA_HUY','DA_GOP')),
  round int NOT NULL DEFAULT 1,
  urgent boolean NOT NULL DEFAULT false,
  urgent_reason text,
  needed_by date,
  pr_code text,
  budget_code text,
  amount numeric(20,2) CHECK (amount >= 0),
  currency text CHECK (currency IN ('VND','USD','HKD')),
  supplier_name text,
  requester_id int NOT NULL REFERENCES users(id),
  division text REFERENCES divisions(code),
  channel text NOT NULL CHECK (channel IN ('PORTAL','EMAIL')),
  merged_into int REFERENCES review_cases(id),
  waiting_since timestamptz,
  reminded_at timestamptz,
  cancel_warned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_cases_requester ON review_cases (requester_id);
CREATE INDEX review_cases_status ON review_cases (status);

CREATE TABLE review_parts (
  id serial PRIMARY KEY,
  case_id int NOT NULL REFERENCES review_cases(id),
  part text NOT NULL CHECK (part IN ('FINANCE','LEGAL')),
  status text NOT NULL DEFAULT 'CHO_NHAN'
    CHECK (status IN ('CHO_NHAN','DANG_XEM','DAT','BO_SUNG','TU_CHOI','DA_DONG')),
  assignee_id int REFERENCES users(id),
  started_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  warned_at timestamptz,
  overdue_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (case_id, part)
);

CREATE TABLE review_files (
  id serial PRIMARY KEY,
  case_id int NOT NULL REFERENCES review_cases(id),
  name text NOT NULL,
  name_key text NOT NULL,
  round int NOT NULL,
  seq int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('REQUESTER','REVIEWER')),
  sha256 text NOT NULL,
  size int NOT NULL,
  mime text NOT NULL,
  object_key text NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('CLEAN','NOT_SCANNED')),
  uploaded_by int REFERENCES users(id),
  channel text NOT NULL CHECK (channel IN ('PORTAL','EMAIL')),
  visibility text NOT NULL CHECK (visibility IN ('INTERNAL','SHARED')),
  stale boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_files_case ON review_files (case_id);

CREATE TABLE review_templates (
  id serial PRIMARY KEY,
  doc_type text CHECK (doc_type IN ('TO_TRINH','HOP_DONG','PHU_LUC')),
  result text NOT NULL CHECK (result IN ('DAT','BO_SUNG','TU_CHOI')),
  subject text NOT NULL,
  body text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  updated_by int REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE review_decisions (
  id serial PRIMARY KEY,
  case_id int NOT NULL REFERENCES review_cases(id),
  part_id int NOT NULL REFERENCES review_parts(id),
  part text NOT NULL,
  round int NOT NULL,
  result text NOT NULL CHECK (result IN ('DAT','BO_SUNG','TU_CHOI')),
  reason text,
  file_hashes text[] NOT NULL,
  file_ids int[] NOT NULL,
  template_id int REFERENCES review_templates(id),
  decided_by int NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL,
  decided_at timestamptz NOT NULL,
  valid boolean NOT NULL DEFAULT true,
  -- true khi kết quả đã được phát hành cho người đề xuất.
  published boolean NOT NULL DEFAULT false
);
CREATE INDEX review_decisions_case ON review_decisions (case_id);

CREATE TABLE review_messages (
  id serial PRIMARY KEY,
  case_id int NOT NULL REFERENCES review_cases(id),
  channel text NOT NULL CHECK (channel IN ('PORTAL','EMAIL')),
  author_id int REFERENCES users(id),
  body text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('INTERNAL','SHARED')),
  message_id text,
  in_reply_to text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_messages_case ON review_messages (case_id);

CREATE TABLE review_mail_outbox (
  id serial PRIMARY KEY,
  case_id int REFERENCES review_cases(id),
  to_user int REFERENCES users(id),
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  auto boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENT','FAILED','SUPPRESSED')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  message_id text NOT NULL UNIQUE,
  in_reply_to text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX review_mail_outbox_queue ON review_mail_outbox (next_attempt_at) WHERE status = 'QUEUED';

CREATE TABLE review_mail_inbound (
  id serial PRIMARY KEY,
  -- NULL cho bản ghi thư trùng.
  message_id text UNIQUE,
  from_email text NOT NULL,
  subject text NOT NULL,
  outcome text NOT NULL,
  note text,
  case_id int REFERENCES review_cases(id),
  received_at timestamptz NOT NULL DEFAULT now()
);

-- QT03-BR-05: không xóa tệp, trao đổi và kết luận.
CREATE TRIGGER review_files_no_delete BEFORE DELETE ON review_files
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER review_messages_no_delete BEFORE DELETE ON review_messages
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER review_decisions_no_delete BEFORE DELETE ON review_decisions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

INSERT INTO roles (code, name) VALUES ('REVIEW_LEAD', 'Điều phối rà soát')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT r, p FROM (VALUES
  ('review.submit', ARRAY['REQUESTER','BUDGET_OWNER','BMS_OFFICER','BMS_MANAGER','FAD_CHECKER_1','FAD_ACCOUNTANT','LEGAL_REVIEWER','REVIEW_LEAD']),
  ('review.finance', ARRAY['FAD_CHECKER_1','FAD_ACCOUNTANT']),
  ('review.legal', ARRAY['LEGAL_REVIEWER']),
  ('review.coordinate', ARRAY['REVIEW_LEAD']),
  ('review.audit', ARRAY['INTERNAL_AUDITOR'])
) AS m(p, roles) CROSS JOIN LATERAL unnest(m.roles) AS r
ON CONFLICT DO NOTHING;

INSERT INTO review_templates (doc_type, result, subject, body) VALUES
  (NULL, 'DAT', '[{{Ma_Ho_So}}] Kết quả rà soát: Đạt yêu cầu',
   E'Kính gửi {{Ten_Nguoi_Gui}},\n\nHồ sơ {{Ma_Ho_So}} ({{Loai_Ho_So}}), phiên bản {{Phien_Ban}}: {{Trang_Thai_Review}}.\n\nNhận xét:\n{{Tom_Tat_Nhan_Xet}}\n\nTệp trả về: {{Ten_File_Da_Review}}\n\nLưu ý: kết quả này là đủ điều kiện để trình, không thay thế phê duyệt.'),
  (NULL, 'BO_SUNG', '[{{Ma_Ho_So}}] Đề nghị bổ sung hồ sơ',
   E'Kính gửi {{Ten_Nguoi_Gui}},\n\nHồ sơ {{Ma_Ho_So}} ({{Loai_Ho_So}}), phiên bản {{Phien_Ban}}: {{Trang_Thai_Review}}.\n\nNội dung cần bổ sung:\n{{Tom_Tat_Nhan_Xet}}\n\nTệp trả về: {{Ten_File_Da_Review}}\n\nVui lòng nộp bản mới vào đúng hồ sơ này.'),
  (NULL, 'TU_CHOI', '[{{Ma_Ho_So}}] Kết quả rà soát: Từ chối',
   E'Kính gửi {{Ten_Nguoi_Gui}},\n\nHồ sơ {{Ma_Ho_So}} ({{Loai_Ho_So}}), phiên bản {{Phien_Ban}}: {{Trang_Thai_Review}}.\n\nLý do:\n{{Tom_Tat_Nhan_Xet}}\n\nTệp trả về: {{Ten_File_Da_Review}}');
