// Cổng giao tiếp của module. Module khác chỉ được require file này.
const { config } = require('../../shared/config');
const { runJobs } = require('./jobs');
const { createMailer } = require('./mail-adapter');

// Gọi lúc khởi động: cấu hình thư sai thì dừng ngay.
const assertMailMode = () => { createMailer(config.mailMode); };

module.exports = { assertMailMode, runJobs };
