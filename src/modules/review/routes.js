// Đường dẫn /api/review. Mọi route có requirePermission; quyền trên từng hồ sơ kiểm trong service.
const { Router } = require('express');
const { authenticate } = require('../identity/index');
const { registerAdminRoutes } = require('./admin-routes');
const { registerCaseRoutes } = require('./case-routes');
const { registerPartRoutes } = require('./part-routes');

const reviewRouter = Router();
reviewRouter.use(authenticate);
registerCaseRoutes(reviewRouter);
registerPartRoutes(reviewRouter);
registerAdminRoutes(reviewRouter);

module.exports = { reviewRouter };
