-- Tùy chỉnh bước Lập và bước Phê duyệt của luồng ngân sách. NULL = mặc định: ai có quyền lập đều gửi được, phê duyệt bằng bản ký.
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS options jsonb;
-- Chụp lại cấu hình khi gửi duyệt, đổi luồng sau đó không ảnh hưởng phiếu đang chạy.
ALTER TABLE budget_plans ADD COLUMN IF NOT EXISTS options jsonb;
