const cors = require('cors');
const express = require('express');
const helmet = require('helmet');
const { adminRouter } = require('./admin/routes');
const { delegationsRouter } = require('./admin/delegations');
const { rolesRouter } = require('./admin/roles');
const { announcementRouter } = require('./announcements');
const { auditRouter } = require('./audit-routes');
const { currencyRouter } = require('./currency');
const { feedbackRouter } = require('./feedback');
const { monitoringRouter } = require('./monitoring');
const { authRouter } = require('./auth/routes');
const { adjustmentsRouter } = require('./budget/adjustments');
const { controlRouter } = require('./budget/control');
const { ledgerRouter } = require('./budget/ledger');
const { plansRouter } = require('./budget/plans');
const { recordsRouter } = require('./records');
const { criteriaRouter } = require('./suppliers/criteria');
const { supplierDivisionsRouter } = require('./suppliers/divisions');
const { evaluationsRouter } = require('./suppliers/evaluations');
const { suppliersRouter } = require('./suppliers/suppliers');
const { catalogRouter } = require('./catalog');
const { config } = require('./config');
const { errorHandler } = require('./http');

const app = express();

app.disable('x-powered-by');
app.use(helmet());
if (config.corsOrigin) app.use(cors({ origin: config.corsOrigin.split(',') }));
// Báo lỗi kèm ảnh cần giới hạn lớn hơn; đặt trước parser chung.
app.use('/api/feedback', express.json({ limit: '12mb' }));
app.use(express.json({ limit: '1mb' }));

const { version } = require('./version');
const health = (_req, res) => res.json({ status: 'ok', version });
app.get('/health', health);
app.get('/api/health', health);

app.use('/api/auth', authRouter);
app.use('/api/admin/roles', rolesRouter);
app.use('/api/admin', adminRouter);
app.use('/api/delegations', delegationsRouter);
app.use('/api/announcements', announcementRouter);
app.use('/api/audit', auditRouter);
app.use('/api/currencies', currencyRouter);
app.use('/api/feedback', feedbackRouter);
app.use('/api/monitoring', monitoringRouter);
app.use('/api/catalog', catalogRouter);
app.use('/api/budget-plans', plansRouter);
app.use('/api/budget-control', controlRouter);
app.use('/api/budget-adjustments', adjustmentsRouter);
app.use('/api/budget-ledger', ledgerRouter);
app.use('/api/suppliers', suppliersRouter);
app.use('/api/records', recordsRouter);
app.use('/api/supplier-criteria', criteriaRouter);
app.use('/api/supplier-evaluations', evaluationsRouter);
app.use('/api/supplier-divisions', supplierDivisionsRouter);

app.use(errorHandler);

module.exports = { app };
