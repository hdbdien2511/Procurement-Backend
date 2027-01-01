const { app } = require('./app');
const { config } = require('./shared/config');
const budget = require('./modules/budget/index');
const contracts = require('./modules/contracts/index');
const platform = require('./modules/platform/index');
const review = require('./modules/review/index');

if (config.ssoMock) console.warn('SSO_MOCK=true: đăng nhập không cần mật khẩu. Chỉ dùng với dữ liệu giả.');

if (!['off', 'mock'].includes(config.mailMode)) {
  console.warn('MAIL_MODE chỉ nhận off hoặc mock; cấu hình Exchange tại trang Quản trị.');
}
setInterval(() => review.runJobs().catch((e) => console.error('Review jobs failed:', e)), 60000);
setInterval(() => review.pollMailIfDue().catch((e) => console.error('Mail poll failed:', e.message)), 5000);

// Nhắc hạn ngân sách một lần mỗi ngày; thư thông báo gửi qua kênh thư đã cấu hình.
setInterval(() => budget.runReminders()
  .then(async () => platform.flushNotices(await review.currentMailer()))
  .catch((e) => console.error('Budget notices failed:', e.message)), 60000);

// Nhắc hạn hợp đồng một lần mỗi ngày.
setInterval(() => contracts.scanSigned()
  .then(() => contracts.runReminders())
  .then(async () => platform.flushNotices(await review.currentMailer()))
  .catch((e) => console.error('Contract reminders failed:', e.message)), 60000);

app.listen(config.port, () => {
  console.log(`API listening on :${config.port}`);
});
