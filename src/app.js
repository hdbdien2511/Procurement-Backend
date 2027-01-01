const cors = require('cors');
const express = require('express');
const helmet = require('helmet');
const audit = require('./modules/audit/routes');
const budget = require('./modules/budget/routes');
const catalog = require('./modules/catalog/routes');
const contracts = require('./modules/contracts/routes');
const { authenticate } = require('./modules/identity/index');
const identity = require('./modules/identity/routes');
const platform = require('./modules/platform/routes');
const purchasing = require('./modules/purchasing/routes');
const review = require('./modules/review/routes');
const suppliers = require('./modules/suppliers/routes');
const workflow = require('./modules/workflow/routes');
const { flowMonitorRouter } = require('./flow-monitor');
const { recordsRouter } = require('./records');
const { config } = require('./shared/config');
const { errorHandler } = require('./shared/http');

const app = express();

app.disable('x-powered-by');
app.use(helmet());
// Word sửa tệp qua WebDAV: xác thực bằng liên kết riêng, đặt trước CORS để giữ được phản hồi OPTIONS.
app.use('/api/dav', review.davRouter);
if (config.corsOrigin) app.use(cors({ origin: config.corsOrigin.split(',') }));
// Báo lỗi kèm ảnh cần giới hạn lớn hơn; đặt trước parser chung.
app.use('/api/feedback', express.json({ limit: '12mb' }));
// Hồ sơ rà soát gửi tệp base64: phải đăng nhập trước khi đọc body lớn.
app.use('/api/review', authenticate, express.json({ limit: '70mb' }));
app.use(/^\/api\/budget-plans\/\d+\/(signed-files|external)$/, authenticate, express.json({ limit: '70mb' }));
app.use('/api/budget-actuals', authenticate, express.json({ limit: '10mb' }));
app.use('/api/budget-attachments', authenticate, express.json({ limit: '70mb' }));
app.use('/api/budget-packages', authenticate, express.json({ limit: '70mb' }));
app.use('/api/contracts/import', authenticate, express.json({ limit: '5mb' }));
app.use(express.json({ limit: '1mb' }));

const { version } = require('./shared/version');
const health = (_req, res) => res.json({ status: 'ok', version });
app.get('/health', health);
app.get('/api/health', health);

app.use('/api/auth', identity.authRouter);
app.use('/api/admin/roles', identity.rolesRouter);
app.use('/api/admin', identity.adminRouter);
app.use('/api/admin', workflow.workflowRouter);
app.use('/api/delegations', identity.delegationsRouter);
app.use('/api/announcements', platform.announcementRouter);
app.use('/api/audit', audit.auditRouter);
app.use('/api/currencies', catalog.currencyRouter);
app.use('/api/feedback', platform.feedbackRouter);
app.use('/api/deploy', platform.deployRouter);
app.use('/api/monitoring', platform.monitoringRouter);
app.use('/api/roadmap', platform.roadmapRouter);
app.use('/api/catalog', catalog.catalogRouter);
app.use('/api/budget-plans', budget.plansRouter);
app.use('/api/budget-control', budget.controlRouter);
app.use('/api/budget-adjustments', budget.adjustmentsRouter);
app.use('/api/budget-ledger', budget.ledgerRouter);
app.use('/api/budget-cycles', budget.cyclesRouter);
app.use('/api/budget-actuals', budget.actualsRouter);
app.use('/api/budget-attachments', budget.attachmentsRouter);
app.use('/api/budget-packages', budget.packagesRouter);
app.use('/api/budget-dashboard', budget.dashboardRouter);
app.use('/api/purchase-requests', purchasing.requestsRouter);
app.use('/api/suppliers', suppliers.suppliersRouter);
app.use('/api/records', recordsRouter);
app.use('/api/flow-monitor', flowMonitorRouter);
app.use('/api/review', review.reviewRouter);
app.use('/api/contracts', contracts.contractsRouter);
app.use('/api/supplier-criteria', suppliers.criteriaRouter);
app.use('/api/supplier-evaluations', suppliers.evaluationsRouter);
app.use('/api/supplier-divisions', suppliers.supplierDivisionsRouter);
app.use('/api/supplier-list', suppliers.annualListRouter);

app.use(errorHandler);

module.exports = { app };
