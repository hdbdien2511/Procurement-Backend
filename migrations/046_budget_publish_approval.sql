-- Phát hành kỳ ngân sách cần hai người: một người trình, người khác duyệt.
-- publish_request: {divisions, by, byName, at}; NULL là không có yêu cầu đang chờ.
ALTER TABLE budget_cycles ADD COLUMN publish_request jsonb;

-- Thư thông báo kèm được một tệp (tệp tổng hợp ngân sách của Phòng ban).
ALTER TABLE notice_mails ADD COLUMN attachment_name text, ADD COLUMN attachment bytea;
