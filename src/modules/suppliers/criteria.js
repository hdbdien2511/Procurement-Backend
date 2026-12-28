// Tiêu chí mở rộng theo nhóm NCC và năm.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { STANDARD, validateExtra } = require('./scoring');

const criteriaRouter = Router();
criteriaRouter.use(authenticate);

const year = z.coerce.number().int().min(2000).max(2100);

const listExtra = async (c, groupId, y) => (await c.query(
  'SELECT name, weight FROM evaluation_criteria WHERE group_id = $1 AND year = $2 ORDER BY id',
  [groupId, y],
)).rows;

criteriaRouter.get(
  '/',
  requirePermission('supplier.view', 'supplier_eval.manage'),
  h(async (req, res) => {
    const q = z.object({ year }).parse(req.query);
    const groups = await pool.query('SELECT id, name FROM supplier_groups ORDER BY name');
    const items = await pool.query(
      'SELECT group_id AS "groupId", name, weight FROM evaluation_criteria WHERE year = $1 ORDER BY id',
      [q.year],
    );
    res.json({ standard: STANDARD, groups: groups.rows, items: items.rows });
  }),
);

criteriaRouter.put(
  '/',
  requirePermission('supplier_eval.manage'),
  h(async (req, res) => {
    const b = z
      .object({
        groupId: z.number().int(),
        year: z.number().int().min(2000).max(2100),
        criteria: z.array(z.object({ name: z.string().trim().min(1).max(100), weight: z.number().int() })),
      })
      .parse(req.body);
    const error = validateExtra(b.criteria);
    if (error) throw new HttpError(400, 'BAD_CRITERIA', error);
    await tx(async (c) => {
      const before = await listExtra(c, b.groupId, b.year);
      await c.query('DELETE FROM evaluation_criteria WHERE group_id = $1 AND year = $2', [b.groupId, b.year]);
      for (const x of b.criteria) {
        await c.query('INSERT INTO evaluation_criteria (group_id, year, name, weight) VALUES ($1,$2,$3,$4)', [
          b.groupId, b.year, x.name, x.weight,
        ]);
      }
      await audit(c, req.user.id, 'EVAL_CRITERIA_UPDATE', 'evaluation_criteria', `${b.groupId}-${b.year}`, before, b.criteria);
    });
    res.json({ ok: true });
  }),
);

module.exports = { criteriaRouter, listExtra };
