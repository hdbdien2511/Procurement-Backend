// Lớp giao tiếp thư chung: đổi giao thức (EWS, IMAP + SMTP) không đụng nghiệp vụ.
const { MODES, PROTOCOLS, shortError } = require('./mail-config');
const { createEws } = require('./mail-ews');
const { createImapSmtp } = require('./mail-imap-smtp');
const { messageOptions } = require('./mail-mime');

// settings: cấu hình kèm mật khẩu rõ, chỉ cần cho ews và imap_smtp.
function createMailer(mode, settings) {
  // off: không gửi, thư nằm trong hàng đợi. mock: coi như gửi thành công; thư đến nạp qua /mail/simulate.
  if (mode === 'off' || mode === 'mock') {
    return { mode, canSend: mode === 'mock', canReceive: false, send: async () => {}, checks: [] };
  }
  if (!PROTOCOLS.includes(mode)) throw new Error(`Chế độ thư không hợp lệ: ${mode}. Chọn một trong ${MODES.join(', ')}.`);
  if (!settings?.password) throw new Error(`Kết nối ${mode} chưa được cài đặt đầy đủ: thiếu cấu hình hoặc mật khẩu.`);
  const transport = mode === 'ews' ? createEws(settings) : createImapSmtp(settings);
  const safe = (e) => Object.assign(new Error(shortError(e, settings.password)), { network: e.network });
  return {
    mode,
    canSend: true,
    canReceive: true,
    open: () => transport.open().catch((e) => { throw safe(e); }),
    send: (message) => transport.send(messageOptions(settings, message)).catch((e) => { throw safe(e); }),
    checks: transport.checks.map(([name, run]) => [name, () => run().catch((e) => { throw safe(e); })]),
  };
}

module.exports = { createMailer };
