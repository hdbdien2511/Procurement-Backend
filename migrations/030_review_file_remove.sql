-- Gỡ tệp khỏi hồ sơ rà soát: chỉ ẩn, giữ nguyên dòng và đối tượng đã lưu (QT03-BR-05).
ALTER TABLE review_files
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by integer REFERENCES users(id);
