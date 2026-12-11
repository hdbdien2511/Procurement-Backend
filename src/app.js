const cors = require('cors');
const express = require('express');
const helmet = require('helmet');
const { adminRouter } = require('./admin/routes');
const { authRouter } = require('./auth/routes');
const { adjustmentsRouter } = require('./budget/adjustments');
const { controlRouter } = require('./budget/control');
const { ledgerRouter } = require('./budget/ledger');
const { plansRouter } = require('./budget/plans');
const { suppliersRouter } = require('./suppliers/suppliers');
const { catalogRouter } = require('./catalog');
const { config } = require('./config');
const { errorHandler } = require('./http');

const app = express();

app.disable('x-powered-by');
app.use(helmet());
if (config.corsOrigin) app.use(cors({ origin: config.corsOrigin.split(',') }));
app.use(express.json({ limit: '1mb' }));

const health = (_req, res) => res.json({ status: 'ok' });
app.get('/health', health);
app.get('/api/health', health);

app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api/catalog', catalogRouter);
app.use('/api/budget-plans', plansRouter);
app.use('/api/budget-control', controlRouter);
app.use('/api/budget-adjustments', adjustmentsRouter);
app.use('/api/budget-ledger', ledgerRouter);
app.use('/api/suppliers', suppliersRouter);

app.use(errorHandler);

module.exports = { app };
