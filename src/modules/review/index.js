// Cổng giao tiếp của module. Module khác chỉ được require file này.
const { contractLines } = require('./contract-text');
const { currentMailer, runJobs } = require('./jobs');
const { pollMailIfDue } = require('./mail-poll');
const { runningFlows } = require('./monitor');
const { notifyInApp } = require('./notify');

module.exports = { contractLines, currentMailer, notifyInApp, pollMailIfDue, runJobs, runningFlows };
