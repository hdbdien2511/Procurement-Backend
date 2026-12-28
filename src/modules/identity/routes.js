module.exports = {
  ...require('./auth-routes'),
  ...require('./user-routes'),
  ...require('./role-routes'),
  ...require('./delegation-routes'),
};
