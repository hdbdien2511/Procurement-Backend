-- Báo lỗi kết thúc ở Đã xử lý hoặc Từ chối, không còn bước người gửi xác nhận rồi Đóng.
UPDATE feedback SET
  status = CASE WHEN resolution_type IN ('NOT_A_BUG','WONT_FIX') THEN 'REJECTED' ELSE 'RESOLVED' END,
  resolved_at = COALESCE(resolved_at, closed_at, updated_at),
  closed_at = NULL,
  version = version + 1
WHERE status = 'CLOSED';
