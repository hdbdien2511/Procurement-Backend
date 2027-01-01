// Ngày YYYY-MM-DD phải có thật trên lịch: 2027-02-30 khớp mẫu nhưng PostgreSQL báo lỗi,
// còn Date của JavaScript thì tự cuộn sang tháng 3. Không phụ thuộc thư viện.
function isIsoDate(value) {
  // Năm 0000 không có trong PostgreSQL.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const at = Date.parse(value);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === value;
}

module.exports = { isIsoDate };
