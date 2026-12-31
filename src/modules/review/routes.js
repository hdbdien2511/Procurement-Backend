// Đường dẫn /api/review. Mọi route có requirePermission; quyền trên từng hồ sơ kiểm trong service.
const { Router } = require('express');
const { authenticate } = require('../identity/index');
const { registerAdminRoutes } = require('./admin-routes');
const { registerCaseRoutes } = require('./case-routes');
const { davRouter } = require('./dav');
const { registerMailRoutes } = require('./mail-routes');
const { registerPartRoutes } = require('./part-routes');
const { registerRuleRoutes } = require('./rule-routes');
const { registerValueRoutes } = require('./value-routes');
const { registerNegotiationRoutes } = require('./negotiation-routes');
const { registerNotificationRoutes } = require('./notification-routes');

const reviewRouter = Router();
reviewRouter.use(authenticate);
registerCaseRoutes(reviewRouter);
registerPartRoutes(reviewRouter);
registerAdminRoutes(reviewRouter);
registerMailRoutes(reviewRouter);
registerRuleRoutes(reviewRouter);
registerValueRoutes(reviewRouter);
registerNegotiationRoutes(reviewRouter);
registerNotificationRoutes(reviewRouter);

module.exports = { davRouter, reviewRouter };
