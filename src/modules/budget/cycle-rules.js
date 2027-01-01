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

// Vai trò đặt ở luồng ngân sách cho bước FAD tổng hợp (draftRole) và FAD phê duyệt phát hành (publishRole).
// optionsByDivision: {mã Phòng ban: options}. null là được làm; chưa đặt vai trò thì ai có quyền quản lý kỳ cũng được.
// userIds: người đang thao tác và những người đã ủy quyền cho họ, để xét bước chỉ định người.
function roleGateError(optionsByDivision, userRoles, key, userIds = []) {
  const userKey = key.replace('Role', 'UserId');
  const blocked = Object.keys(optionsByDivision).filter((d) => (optionsByDivision[d][key] && !userRoles.includes(optionsByDivision[d][key]))
    || personError(optionsByDivision[d][userKey], userIds, ''));
  if (!blocked.length) return null;
  const step = key === 'publishRole' ? 'phê duyệt phát hành' : 'tổng hợp';
  return { code: 'FORBIDDEN_ROLE', message: `Luồng ngân sách giao bước ${step} của ${blocked.join(', ')} cho người hoặc vai trò khác.` };
}

// Bước đã chỉ định người (một hoặc nhiều) thì chỉ những người đó, hoặc người được họ ủy quyền, làm được.
function personError(chosen, userIds, step) {
  const list = [].concat(chosen || []);
  if (!list.length || list.some((id) => userIds.includes(id))) return null;
  return { code: 'FORBIDDEN_PERSON', message: `Luồng ngân sách chỉ định người khác làm bước ${step}.` };
}

// Phát hành thẳng khi luồng của mọi Phòng ban được chọn đã gỡ bước phê duyệt phát hành.
const releasesDirectly = (optionsByDivision) => {
  const list = Object.values(optionsByDivision);
  return list.length > 0 && list.every((o) => o.publishOff);
};

// Khóa tay: chỉ kỳ đang mở và không còn yêu cầu phát hành chờ duyệt. null là được khóa.
// Xóa được khi chưa Phòng ban nào nhận phiếu, kể cả kỳ đã mở.
function deleteError(status, released) {
  if (status === 'CLOSED') return { code: 'BAD_STATE', message: 'Kỳ đã khóa, không xóa được.' };
  if (released > 0) return { code: 'BAD_STATE', message: 'Đã có Phòng ban nhận phiếu, không xóa được kỳ.' };
  return null;
}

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

// Thư và thông báo phát hành. Quản trị sửa được ở luồng ngân sách; bỏ trống là dùng mẫu này.
const RELEASE_TEMPLATE = {
  mailSubject: 'Phát hành ngân sách năm {nam}: {phong_ban}',
  mailBody: 'Phân công và lập dự toán, hạn nộp {han_nop}. Tệp tổng hợp số năm {nam_truoc} gửi kèm.',
  noticeTitle: 'Phát hành ngân sách năm {nam}',
  noticeBody: 'Phòng ban bắt đầu lập dự toán, hạn nộp {han_nop}.',
};

// Điền mẫu của một phần (mailSubject...). Chỗ chèn không có giá trị thì giữ nguyên để người soạn thấy mình gõ sai.
function releaseText(options, part, { year, division = '', due }) {
  const values = {
    nam: String(year), nam_truoc: String(year - 1), phong_ban: division,
    han_nop: due ? due.split('-').reverse().join('/') : 'chưa đặt',
  };
  return (options?.[part] || RELEASE_TEMPLATE[part]).replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all);
}

module.exports = {
  RELEASE_TEMPLATE, releaseText, DEADLINES, checkActuals, closeError, deleteError, lockedError, decisionError, parseDeadlines, roleGateError, releasesDirectly, personError };
