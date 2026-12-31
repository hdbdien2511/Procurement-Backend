// Cổng giao tiếp của module. Module khác chỉ được require file này.
const { currentMailer, runJobs } = require('./jobs');
const { pollMailIfDue } = require('./mail-poll');
const { runningFlows } = require('./monitor');

module.exports = { currentMailer, pollMailIfDue, runJobs, runningFlows };
