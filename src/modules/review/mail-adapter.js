// Lớp giao tiếp thư chung: đổi giao thức (EWS, IMAP + SMTP) không đụng nghiệp vụ.
const MODES = ['off', 'mock', 'ews'];

function createMailer(mode) {
  // off: không gửi, thư nằm trong hàng đợi.
  if (mode === 'off') return { mode, canSend: false, send: async () => {}, fetchNew: async () => [] };
  // mock: coi như gửi thành công; thư đến nạp qua /mail/simulate.
  if (mode === 'mock') return { mode, canSend: true, send: async () => {}, fetchNew: async () => [] };
  if (mode === 'ews') throw new Error('MAIL_MODE=ews chưa được cài đặt: đang chờ IT cung cấp thông tin Exchange (QT03-Q-07).');
  throw new Error(`MAIL_MODE không hợp lệ: ${mode}. Chọn một trong ${MODES.join(', ')}.`);
}

module.exports = { createMailer };
