-- Sửa tệp rà soát bằng Word qua WebDAV: mỗi liên kết gắn một người, một tệp, tự hết hạn.
CREATE TABLE review_edit_sessions (
  token_hash text PRIMARY KEY,
  file_id int NOT NULL REFERENCES review_files(id) ON DELETE CASCADE,
  case_id int NOT NULL REFERENCES review_cases(id) ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Bản góp ý sinh ra khi Word lưu; lưu tiếp thì cập nhật bản này.
  saved_file_id int REFERENCES review_files(id) ON DELETE SET NULL,
  lock_token text,
  lock_until timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_edit_sessions_file ON review_edit_sessions (file_id);
