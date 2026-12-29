// Cấu hình luồng duyệt, chỉ ADMIN.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { APPROVE_TYPES, authenticate, requirePermission, rolesWithPermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { CONSULT_GROUPS } = require('../catalog/index');
const { DEFAULT_SLA_DAYS, SCOPED_TYPES, SCOPE_TYPES, STEP_KINDS, validateSteps } = require('./engine');
const { getSteps, listTemplates } = require('./store');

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
        scoped: SCOPED_TYPES.includes(type),
        defaultSlaDays: DEFAULT_SLA_DAYS,
        templates: (await listTemplates(pool, type)).filter((t) => t.scopeType !== 'DEFAULT'),
      });
    }
    res.json(items);
  }),
);

const scopeSchema = z.object({ scopeType: z.enum(SCOPE_TYPES).default('DEFAULT'), scopeValue: z.string().default('') });

// Phạm vi của mẫu phải là Khối hoặc Phòng ban có thật.
async function assertScope(c, type, { scopeType, scopeValue }) {
  if (scopeType === 'DEFAULT') {
    if (scopeValue) throw new HttpError(400, 'BAD_SCOPE', 'Mẫu mặc định không gắn phạm vi.');
    return;
  }
  if (!SCOPED_TYPES.includes(type)) throw new HttpError(400, 'BAD_SCOPE', 'Loại hồ sơ này chỉ có mẫu mặc định.');
  const column = scopeType === 'GROUP' ? 'group_name' : 'code';
  const r = await c.query(`SELECT 1 FROM public_divisions WHERE ${column} = $1 LIMIT 1`, [scopeValue]);
  if (!r.rowCount) throw new HttpError(400, 'BAD_SCOPE', 'Không tìm thấy Khối hoặc Phòng ban.');
}

const currentSteps = async (c, type, scope) => (scope.scopeType === 'DEFAULT'
  ? getSteps(c, type)
  : (await listTemplates(c, type)).find((t) => t.scopeType === scope.scopeType && t.scopeValue === scope.scopeValue)?.steps || null);

const auditId = (type, { scopeType, scopeValue }) => (scopeType === 'DEFAULT' ? type : `${type}:${scopeType}:${scopeValue}`);

workflowRouter.put(
  '/workflows/:type',
  requirePermission('workflow.configure'),
  h(async (req, res) => {
    const { type } = req.params;
    const b = scopeSchema
      .extend({
        steps: z.array(
          z.object({
            id: z.string(), name: z.string().trim(), role: z.string(), kind: z.enum(STEP_KINDS), minAmount: z.number().nullable(),
            slaDays: z.number().optional(), onlyNew: z.boolean().optional(), consultGroup: z.string().nullish(), optional: z.boolean().optional(),
          }),
        ),
      })
      .parse(req.body);
    const allowed = APPROVE_TYPES.includes(type) ? (await approverRoles(pool, type)).map((r) => r.code) : [];
    const error = validateSteps(type, b.steps, allowed, CONSULT_GROUPS.map((g) => g.code));
    if (error) throw new HttpError(400, 'BAD_WORKFLOW', error);
    await tx(async (c) => {
      await assertScope(c, type, b);
      const before = await currentSteps(c, type, b);
      await c.query(
        `INSERT INTO workflows (entity_type, scope_type, scope_value, steps, updated_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (entity_type, scope_type, scope_value) DO UPDATE SET steps = $4, updated_by = $5, updated_at = now()`,
        [type, b.scopeType, b.scopeValue, JSON.stringify(b.steps), req.user.id],
      );
      await audit(c, req.user.id, 'WORKFLOW_UPDATE', 'workflow', auditId(type, b), before, b.steps);
    });
    res.json({ ok: true });
  }),
);

// Bỏ mẫu riêng, phạm vi đó quay về mẫu cấp trên.
workflowRouter.delete(
  '/workflows/:type',
  requirePermission('workflow.configure'),
  h(async (req, res) => {
    const { type } = req.params;
    const scope = scopeSchema.parse(req.query);
    if (scope.scopeType === 'DEFAULT') throw new HttpError(400, 'BAD_SCOPE', 'Không xóa được mẫu mặc định.');
    await tx(async (c) => {
      const r = await c.query(
        'DELETE FROM workflows WHERE entity_type = $1 AND scope_type = $2 AND scope_value = $3 RETURNING steps',
        [type, scope.scopeType, scope.scopeValue],
      );
      if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy mẫu.');
      await audit(c, req.user.id, 'WORKFLOW_DELETE', 'workflow', auditId(type, scope), r.rows[0].steps, null);
    });
    res.json({ ok: true });
  }),
);

module.exports = { workflowRouter };
