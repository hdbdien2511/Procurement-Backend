const { app } = require('./app');
const { config } = require('./shared/config');
const review = require('./modules/review/index');

if (config.ssoMock) console.warn('SSO_MOCK=true: đăng nhập không cần mật khẩu. Chỉ dùng với dữ liệu giả.');

review.assertMailMode();
setInterval(() => review.runJobs().catch((e) => console.error('Review jobs failed:', e)), 60000);

app.listen(config.port, () => {
  console.log(`API listening on :${config.port}`);
});
