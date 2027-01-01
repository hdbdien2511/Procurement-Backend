// Cổng giao tiếp của module. Module khác chỉ được require file này.
module.exports = {
  ...require('./external'),
  ...require('./middleware'),
  ...require('./permissions'),
  ...require('./directory'),
  ...require('./lookup'),
};
