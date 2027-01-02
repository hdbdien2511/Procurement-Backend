-- Gỡ chứng từ ngân sách: chỉ đánh dấu, không xóa tệp. Không đặt khóa ngoại sang bảng người dùng của module khác.
ALTER TABLE budget_attachments
  ADD COLUMN removed_at timestamptz,
  ADD COLUMN removed_by int;
