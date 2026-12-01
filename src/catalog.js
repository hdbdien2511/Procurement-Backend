const { Router } = require('express');
const { authenticate } = require('./auth/middleware');
const { pool } = require('./db');
const { h } = require('./http');

const catalogRouter = Router();
catalogRouter.use(authenticate);

catalogRouter.get(
  '/',
  h(async (_req, res) => {
    const [divisions, costCodes, costCenters, projects] = await Promise.all([
      pool.query('SELECT code, name FROM divisions ORDER BY code'),
      pool.query('SELECT code, name FROM cost_codes ORDER BY code'),
      pool.query('SELECT code, name FROM cost_centers ORDER BY code'),
      pool.query('SELECT code, name FROM projects ORDER BY code'),
    ]);
    res.json({
      divisions: divisions.rows,
      costCodes: costCodes.rows,
      costCenters: costCenters.rows,
      projects: projects.rows,
    });
  }),
);

module.exports = { catalogRouter };
