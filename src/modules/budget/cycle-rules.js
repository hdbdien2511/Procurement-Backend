// Kiểm tra kỳ ngân sách và dữ liệu thực chi. Không phụ thuộc DB.
const { isIsoDate } = require('../../shared/dates');
const DEADLINES = ['departmentSubmit', 'fadReview', 'groupApproval', 'seniorApproval'];


// Trả về {value} đã bỏ ô trống, hoặc {error}. Các mốc phải tăng dần theo thứ tự quy trình.
function parseDeadlines(input) {
  const value = {};
  let previous = '';
  for (const key of DEADLINES) {
    const date = input?.[key];
    if (!date) continue;
    if (!isIsoDate(date)) return { error: 'Hạn không phải ngày hợp lệ.' };
    if (date < previous) return { error: 'Hạn sau không được sớm hơn hạn trước.' };
    previous = date;
    value[key] = date;
  }
  return { value };
}

/*
 * rows: [{row, month, division, costCode, amount}]. known: {divisions: Set, costCodes: Set}.
 * Dòng trùng (tháng, Phòng ban, mã) được cộng dồn. Số âm là bút toán đảo, vẫn nhận.
 */
function checkActuals(rows, known) {
  const errors = [];
  const sums = new Map();
  rows.forEach((r, i) => {
    const row = r.row ?? i + 1;
    const fail = (message) => errors.push({ row, message });
    const before = errors.length;
    if (!Number.isInteger(r.month) || r.month < 1 || r.month > 12) fail('Tháng phải từ 1 đến 12');
    if (!known.divisions.has(r.division)) fail(`Phòng ban ${r.division || '(trống)'} không có trong Danh mục`);
    if (!known.costCodes.has(r.costCode)) fail(`Mã chi phí ${r.costCode || '(trống)'} không có trong Danh mục`);
    if (!Number.isFinite(r.amount) || Math.abs(r.amount) > 1e15) fail('Số tiền không hợp lệ');
    if (errors.length > before) return;
    const key = `${r.month}|${r.division}|${r.costCode}`;
    const sum = sums.get(key);
    if (sum) sum.amount = Math.round((sum.amount + r.amount) * 100) / 100;
    else sums.set(key, { month: r.month, division: r.division, costCode: r.costCode, amount: r.amount });
  });
  const lines = [...sums.values()];
  const total = Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100;
  return { errors, lines, total };
}

// Quyết định trên yêu cầu phát hành: null là được làm. action: approve | reject.
function decisionError(request, userId, action, reason) {
  if (!request) return { code: 'NO_REQUEST', message: 'Không còn yêu cầu phát hành nào đang chờ.' };
  if (action === 'approve' && request.by === userId) {
    return { code: 'SAME_PERSON', message: 'Người trình không được tự duyệt. Cần một người FAD khác duyệt phát hành.' };
  }
  if (action === 'reject' && request.by !== userId && !reason) return { code: 'REASON_REQUIRED', message: 'Nhập lý do trả lại.' };
  return null;
}

// Kỳ chưa phát hành mà mọi Phòng ban đã tự lập phiếu: vẫn phải mở được kỳ, nếu không thì kẹt (không phát hành, không khóa được).
function openOnly({ status, pending, plans }) {
  return status === 'DRAFT' && pending === 0 && plans > 0;
}

// Khóa tay: chỉ kỳ đang mở và không còn yêu cầu phát hành chờ duyệt. null là được khóa.
function closeError(cycle) {
  if (cycle.status !== 'OPEN') return { code: 'BAD_STATE', message: 'Chỉ khóa được kỳ đang mở. Kỳ chưa phát hành thì xóa.' };
  if (cycle.request) return { code: 'PENDING_PUBLISH', message: 'Đang có yêu cầu phát hành chờ duyệt. Duyệt, trả lại hoặc rút lại trước.' };
  return null;
}

// Kỳ đã khóa: chỉ người có quyền sửa sau khóa. null là được sửa.
function lockedError(status, override) {
  if (status !== 'CLOSED' || override) return null;
  return { code: 'CYCLE_LOCKED', message: 'Kỳ ngân sách đã khóa. Chỉ Quản trị mua sắm hoặc FAD sửa được.' };
}

module.exports = { DEADLINES, checkActuals, closeError, lockedError, decisionError, openOnly, parseDeadlines };
