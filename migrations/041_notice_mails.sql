-- Ngân sách v1.1, đợt F: hàng đợi thư thông báo dùng chung (phát hành, trình, trả lại, nhắc hạn, ban hành).
CREATE TABLE notice_mails (
  id serial PRIMARY KEY,
  to_user int REFERENCES users(id),
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  -- Khóa chống gửi trùng, dùng cho thư nhắc hạn.
  dedupe_key text UNIQUE,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENT','FAILED')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX notice_mails_queue ON notice_mails (next_attempt_at) WHERE status = 'QUEUED';
