const { app } = require('./app');
const { config } = require('./shared/config');
const review = require('./modules/review/index');

if (config.ssoMock) console.warn('SSO_MOCK=true: đăng nhập không cần mật khẩu. Chỉ dùng với dữ liệu giả.');

if (!['off', 'mock'].includes(config.mailMode)) {
  console.warn('MAIL_MODE chỉ nhận off hoặc mock; cấu hình Exchange tại trang Quản trị.');
}
setInterval(() => review.runJobs().catch((e) => console.error('Review jobs failed:', e)), 60000);
setInterval(() => review.pollMailIfDue().catch((e) => console.error('Mail poll failed:', e.message)), 5000);

app.listen(config.port, () => {
  console.log(`API listening on :${config.port}`);
});
