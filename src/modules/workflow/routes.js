// Cấu hình luồng duyệt, chỉ ADMIN.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { APPROVE_TYPES, authenticate, requirePermission, rolesWithPermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { STEP_KINDS, validateSteps } = require('./engine');
const { getSteps } = require('./store');

const workflowRouter = Router();
workflowRouter.use(authenticate);

const approverRoles = (c, type) => rolesWithPermission(c, `${type}.approve`);

workflowRouter.get(
  '/workflows',
  requirePermission('workflow.configure'),
  h(async (_req, res) => {
    const items = [];
    for (const type of APPROVE_TYPES) {
      const roles = await approverRoles(pool, type);
      items.push({
        type,
        roles: roles.map((r) => r.code),
        roleNames: Object.fromEntries(roles.map((r) => [r.code, r.name])),
        steps: await getSteps(pool, type),
      });
    }
    res.json(items);
  }),
);

workflowRouter.put(
  '/workflows/:type',
  requirePermission('workflow.configure'),
  h(async (req, res) => {
    const { type } = req.params;
    const b = z
      .object({
        steps: z.array(
          z.object({
            id: z.string(), name: z.string().trim(), role: z.string(), kind: z.enum(STEP_KINDS), minAmount: z.number().nullable(),
          }),
        ),
      })
      .parse(req.body);
    const allowed = APPROVE_TYPES.includes(type) ? (await approverRoles(pool, type)).map((r) => r.code) : [];
    const error = validateSteps(type, b.steps, allowed);
    if (error) throw new HttpError(400, 'BAD_WORKFLOW', error);
    await tx(async (c) => {
      const before = await getSteps(c, type);
      await c.query(
        `INSERT INTO workflows (entity_type, steps, updated_by) VALUES ($1,$2,$3)
         ON CONFLICT (entity_type) DO UPDATE SET steps = $2, updated_by = $3, updated_at = now()`,
        [type, JSON.stringify(b.steps), req.user.id],
      );
      await audit(c, req.user.id, 'WORKFLOW_UPDATE', 'workflow', type, before, b.steps);
    });
    res.json({ ok: true });
  }),
);

module.exports = { workflowRouter };
