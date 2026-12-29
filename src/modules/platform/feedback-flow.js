// Quy tắc chuyển trạng thái báo lỗi. Hàm thuần, không đụng DB.
const { HttpError } = require('../../shared/http');

const NEXT = {
  NEW: ['IN_PROGRESS', 'NEED_INFO', 'RESOLVED', 'REJECTED'],
  IN_PROGRESS: ['NEED_INFO', 'RESOLVED', 'REJECTED'],
  NEED_INFO: ['IN_PROGRESS', 'RESOLVED', 'REJECTED'],
  RESOLVED: ['IN_PROGRESS', 'CLOSED'],
  REJECTED: ['IN_PROGRESS', 'CLOSED'],
  CLOSED: ['IN_PROGRESS'],
};
const RESOLUTIONS = { RESOLVED: ['FIXED', 'GUIDED', 'DUPLICATE'], REJECTED: ['NOT_A_BUG', 'DUPLICATE', 'WONT_FIX'] };

const fail = (code, message, status = 400) => { throw new HttpError(status, code, message); };

// Người xử lý đổi trạng thái; input.status trùng trạng thái hiện tại nghĩa là giữ nguyên.
function handle(current, input) {
  const status = input.status || current.status;
  const note = (input.note || '').trim();
  if (status === current.status) return { status, changed: false, note };
  if (!NEXT[current.status].includes(status)) fail('BAD_TRANSITION', 'Không chuyển được sang trạng thái này.', 409);
  if (input.internal && (RESOLUTIONS[status] || status === 'NEED_INFO')) fail('PUBLIC_REQUIRED', 'Nội dung này phải gửi cho người báo lỗi, không để nội bộ.');
  if (RESOLUTIONS[status]) {
    if (!RESOLUTIONS[status].includes(input.resolutionType)) fail('RESOLUTION_TYPE', 'Chọn loại kết quả phù hợp.');
    if (!note) fail('RESOLUTION_REQUIRED', 'Nhập kết quả xử lý hoặc lý do.');
  }
  if (status === 'NEED_INFO' && !note) fail('NOTE_REQUIRED', 'Nhập nội dung cần người gửi bổ sung.');
  return { status, changed: true, note };
}

// Người gửi: bổ sung thông tin, xác nhận kết quả, mở lại.
function respond(current, action, text) {
  const body = (text || '').trim();
  const finished = ['RESOLVED', 'REJECTED'].includes(current.status);
  if (action === 'comment') {
    if (!body) fail('NOTE_REQUIRED', 'Nhập nội dung trao đổi.');
    if (current.status === 'CLOSED') fail('CLOSED', 'Báo lỗi đã đóng. Dùng Mở lại nếu còn lỗi.', 409);
    return { status: current.status === 'NEED_INFO' ? 'IN_PROGRESS' : current.status, body };
  }
  if (action === 'confirm') {
    if (!finished) fail('BAD_TRANSITION', 'Chỉ xác nhận khi đã có kết quả.', 409);
    return { status: 'CLOSED', body };
  }
  if (!finished && current.status !== 'CLOSED') fail('BAD_TRANSITION', 'Báo lỗi này đang được xử lý.', 409);
  if (!body) fail('NOTE_REQUIRED', 'Nhập lý do mở lại.');
  return { status: 'IN_PROGRESS', body };
}

module.exports = { NEXT, RESOLUTIONS, handle, respond };
