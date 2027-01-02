// Cổng giao tiếp của module. Module khác chỉ được require file này.
module.exports = { ...require('./records'), ...require('./reminders'), lineInfo: require('./ledger').lineInfo, reserve: require('./ledger').reserve, release: require('./ledger').release, activeLines: require('./ledger').activeLines, recordChanges: require('./changes').recordChanges };
