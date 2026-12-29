function required(key) {
  const v = process.env[key];
  if (!v) throw new Error(`Missing env ${key}`);
  return v;
}

module.exports = {
  config: {
    port: Number(process.env.PORT || 8080),
    databaseUrl: required('DATABASE_URL'),
    jwtSecret: required('JWT_SECRET'),
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
    // Đăng nhập không cần mật khẩu, chỉ dùng thử với dữ liệu giả.
    ssoMock: process.env.SSO_MOCK === 'true',
    corsOrigin: process.env.CORS_ORIGIN || '',
    // Để trống thì trang giám sát báo chưa bật.
    prometheusUrl: process.env.PROMETHEUS_URL || '',
    alertmanagerUrl: process.env.ALERTMANAGER_URL || 'http://alertmanager:9093',
    lokiUrl: process.env.LOKI_URL || 'http://loki:3100',
    maxLoginAttempts: Number(process.env.MAX_LOGIN_ATTEMPTS || 5),
    lockMinutes: Number(process.env.LOCK_MINUTES || 15),
    // Cổng rà soát hồ sơ (QT-03).
    mailMode: process.env.MAIL_MODE || 'off',
    mailAddress: process.env.MAIL_ADDRESS || '',
    // Khóa mã hóa mật khẩu hộp thư lưu trong DB, từ 32 ký tự.
    mailSecretKey: process.env.MAIL_SECRET_KEY || '',
    reviewHolidays: process.env.REVIEW_HOLIDAYS || '',
    reviewAppUrl: process.env.REVIEW_APP_URL || '',
    adHocThreshold: Number(process.env.ADHOC_SUPPLIER_THRESHOLD || 20000000),
  },
};
