const { app } = require('./app');
const { config } = require('./shared/config');

if (config.ssoMock) console.warn('SSO_MOCK=true: đăng nhập không cần mật khẩu. Chỉ dùng với dữ liệu giả.');

app.listen(config.port, () => {
  console.log(`API listening on :${config.port}`);
});
