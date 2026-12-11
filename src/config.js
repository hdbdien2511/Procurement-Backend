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
    maxLoginAttempts: Number(process.env.MAX_LOGIN_ATTEMPTS || 5),
    lockMinutes: Number(process.env.LOCK_MINUTES || 15),
    adHocThreshold: Number(process.env.ADHOC_SUPPLIER_THRESHOLD || 20000000),
  },
};
