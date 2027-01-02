const { ZodError } = require('zod');

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const E6_MESSAGE =
  'Số dư ngân sách khả dụng không đủ cho yêu cầu này. Vui lòng tạo đề nghị điều chuyển hoặc bổ sung ngân sách.';

const E7_SUPPLIER_MESSAGE =
  'Nhà cung cấp chưa được phê duyệt hoặc hồ sơ chưa đáp ứng điều kiện số lượng báo giá theo chính sách.';

const h = (fn) => (req, res, next) => {
  fn(req, res).catch(next);
};

// Mã PostgreSQL lớp 22 do giá trị người dùng gửi: số quá lớn, ngày không tồn tại, ký tự \u0000...
// Chỉ liệt kê từng mã, không lấy cả lớp: 22012 (chia cho 0), 22004... là lỗi lập trình, vẫn phải là 500.
// Đánh đổi: nếu mã trong máy chủ tự truyền sai kiểu cho truy vấn thì cũng thành 400, nên luôn ghi log để soát.
const BAD_INPUT_SQLSTATES = new Set([
  '22001', // chuỗi dài quá cột
  '22003', // số vượt miền của kiểu
  '22007', // sai dạng ngày giờ
  '22008', // ngày giờ ngoài miền (2027-02-30)
  '22021', // byte không hợp lệ (%00)
  '22P02', // không đọc được thành kiểu của cột
  '22P05', // \u0000 trong jsonb
]);

// Lỗi do yêu cầu của người gọi, không phải HttpError hay Zod. Trả về {status, code, message} hoặc null.
function clientError(err) {
  if (!err) return null;
  if (BAD_INPUT_SQLSTATES.has(err.code)) {
    return { status: 400, code: 'VALIDATION', message: 'Dữ liệu không hợp lệ: số, ngày hoặc ký tự nằm ngoài phạm vi cho phép.' };
  }
  if (err.type === 'entity.too.large') return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Dữ liệu gửi lên vượt giới hạn.' };
  // JSON hỏng, đường dẫn mã hóa sai...: express và body-parser đã gắn sẵn mã 4xx.
  if (err.status >= 400 && err.status < 500 && (err.type || err instanceof URIError)) {
    return { status: err.status, code: 'BAD_REQUEST', message: 'Yêu cầu không đúng định dạng.' };
  }
  return null;
}

function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: { code: 'VALIDATION', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') },
    });
  }
  const bad = clientError(err);
  if (bad) {
    if (BAD_INPUT_SQLSTATES.has(err.code)) console.warn('Bad input', req?.method, req?.originalUrl, err.code, err.message);
    return res.status(bad.status).json({ error: { code: bad.code, message: bad.message } });
  }
  if (err && err.code === '23505') {
    return res.status(409).json({ error: { code: 'DUPLICATE', message: 'Dữ liệu đã tồn tại.' } });
  }
  if (err && err.code === '23503') {
    return res.status(400).json({ error: { code: 'INVALID_REFERENCE', message: 'Mã tham chiếu không hợp lệ.' } });
  }
  console.error(err);
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'Lỗi hệ thống.' } });
}

module.exports = { HttpError, E6_MESSAGE, E7_SUPPLIER_MESSAGE, h, clientError, errorHandler };
