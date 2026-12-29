// Cổng giao tiếp của module. Module khác chỉ được require file này.
const { runJobs } = require('./jobs');
const { pollMailIfDue } = require('./mail-poll');

module.exports = { pollMailIfDue, runJobs };
