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

function errorHandler(err, _req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: { code: 'VALIDATION', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') },
    });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Dữ liệu gửi lên vượt giới hạn.' } });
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

module.exports = { HttpError, E6_MESSAGE, E7_SUPPLIER_MESSAGE, h, errorHandler };
