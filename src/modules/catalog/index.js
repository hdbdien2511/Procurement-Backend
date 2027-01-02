// Cổng giao tiếp của module. Module khác chỉ được require file này.
module.exports = {
  ...require('./codes'),
  ...require('./rates'),
  ...require('./main-items'),
};
