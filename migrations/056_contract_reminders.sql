-- Nhắc hạn hợp đồng: mỗi mốc chỉ nhắc một lần. Thông báo trong app có thêm đường dẫn mở đúng màn.
CREATE TABLE contract_reminders (
  key text PRIMARY KEY,
  record_id int NOT NULL REFERENCES contract_records(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE review_notifications ADD COLUMN link text;
