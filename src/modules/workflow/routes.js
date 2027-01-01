// Cấu hình luồng duyệt, chỉ ADMIN.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { APPROVE_TYPES, authenticate, budgetSignerRoles, businessRoles, grantApprove, grantPermissions, requirePermission, roleHolders, rolesWithPermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { CONSULT_GROUPS } = require('../catalog/index');
const { DEFAULT_SLA_DAYS, FAIL_MODES, REVIEW_PARTS, REVIEW_TYPES, SCOPED_TYPES, SCOPE_TYPES, STEP_KINDS, namedOn, permType, planOptions, validateSteps } = require('./engine');
const { getOptions, getSteps, listTemplates } = require('./store');

const workflowRouter = Router();
workflowRouter.use(authenticate);

const approverRoles = (c, type) => rolesWithPermission(c, `${permType(type)}.approve`);
const FLOW_TYPES = [...APPROVE_TYPES, ...REVIEW_TYPES];
// Loại có chọn cách phê duyệt: đính bản ký hoặc duyệt trên hệ thống.
const hasOptions = (type) => type === 'budget_plan' || REVIEW_TYPES.includes(type);

workflowRouter.get(
  '/workflows',
  requirePermission('workflow.configure'),
  h(async (_req, res) => {
    const items = [];
    for (const type of FLOW_TYPES) {
      // Luồng chọn được mọi vai trò nghiệp vụ; vai trò chưa có quyền duyệt được cấp khi lưu.
      const roles = await businessRoles(pool);
      const isPlan = type === 'budget_plan';
      items.push({
        type,
        ...(hasOptions(type) ? { options: await getOptions(pool, type, {}) } : {}),
        ...(isPlan ? {
          creatorRoles: await rolesWithPermission(pool, 'budget_plan.edit'),
          confirmRoles: await budgetSignerRoles(pool),
          cycleRoles: await rolesWithPermission(pool, 'budget_cycle.manage'),
        } : {}),
        roles: roles.map((r) => r.code),
        approvers: (await approverRoles(pool, type)).map((r) => r.code),
        ...(REVIEW_TYPES.includes(type) ? {
          reviewers: {
            FINANCE: (await rolesWithPermission(pool, 'review.finance')).map((r) => r.code),
            LEGAL: (await rolesWithPermission(pool, 'review.legal')).map((r) => r.code),
          },
        } : {}),
        roleNames: Object.fromEntries(roles.map((r) => [r.code, r.name])),
        steps: await getSteps(pool, type),
        scoped: SCOPED_TYPES.includes(type),
        defaultSlaDays: DEFAULT_SLA_DAYS,
        templates: (await listTemplates(pool, type)).filter((t) => t.scopeType !== 'DEFAULT')
          .map((t) => (hasOptions(type) ? { ...t, options: planOptions(t.options) } : t)),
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

// Bước chỉ định người ngoài các bước duyệt: khóa trong options -> quyền mà người đó phải có.
const PERSON_STEPS = {
  draftUserId: 'budget_cycle.manage', publishUserId: 'budget_cycle.manage', prepareUserId: 'budget_plan.edit',
  packageUserId: 'budget_package.manage', ceoUserId: 'budget_package.decide', boardUserId: 'budget_package.decide',
  agmUserId: 'budget_package.decide', applyUserId: 'budget_plan.apply',
};

const stepName = z.string().trim().max(100).default('');
const optionsSchema = z.object({
  prepareName: stepName,
  creatorRole: z.string().nullable().default(null),
  approveName: stepName,
  confirmRole: z.string().nullable().default(null),
  draftName: stepName,
  draftRole: z.string().nullable().default(null),
  publishName: stepName,
  publishRole: z.string().nullable().default(null),
  // Bước đầu đã gỡ khỏi luồng.
  draftOff: z.boolean().default(false),
  publishOff: z.boolean().default(false),
  notifyOff: z.boolean().default(false),
  prepareOff: z.boolean().default(false),
  // Mẫu thư và thông báo phát hành; bỏ trống là dùng mẫu của hệ thống.
  mailSubject: z.string().trim().max(200).default(''),
  mailBody: z.string().trim().max(4000).default(''),
  noticeTitle: z.string().trim().max(200).default(''),
  noticeBody: z.string().trim().max(1000).default(''),
  // Người được chỉ định cho từng bước, một hoặc nhiều; bỏ trống là mọi người đủ quyền.
  ...Object.fromEntries(Object.keys(PERSON_STEPS).map((key) => [key, z.union([z.number().int().positive(), z.array(z.number().int().positive()).max(30)]).nullable().default(null)])),
  // Người nhận thư phát hành; bỏ trống là GĐNV/TPNV và GĐĐH Khối của Phòng ban.
  notifyUserIds: z.array(z.number().int().positive()).max(30).default([]),
});

// Người giữ bất kỳ vai trò nào có quyền này.
async function usersWith(c, permission) {
  const ids = new Set();
  for (const { code } of await rolesWithPermission(c, permission)) {
    for (const id of await roleHolders(c, code, null)) ids.add(id);
  }
  return [...ids];
}

// Người chọn được làm người nhận thư phát hành: có quyền lập, duyệt hoặc quản lý kỳ ngân sách.
const MAIL_PERMISSIONS = ['budget_plan.edit', 'budget_plan.approve', 'budget_cycle.manage'];
const mailCandidates = async (c) => [...new Set((await Promise.all(MAIL_PERMISSIONS.map((p) => usersWith(c, p)))).flat())];

async function assertOptionRoles(c, options) {
  const { creatorRole, confirmRole, draftRole, publishRole } = options;
  for (const [key, permission] of Object.entries(PERSON_STEPS)) {
    const chosen = [].concat(options[key] || []);
    const allowed = chosen.length ? await usersWith(c, permission) : [];
    if (chosen.some((id) => !allowed.includes(id))) {
      throw new HttpError(400, 'BAD_WORKFLOW', 'Người được chỉ định không còn quyền làm bước đó, hãy chọn người khác.');
    }
  }
  if (options.notifyUserIds?.length) {
    const allowed = await mailCandidates(c);
    if (options.notifyUserIds.some((id) => !allowed.includes(id))) {
      throw new HttpError(400, 'BAD_WORKFLOW', 'Người nhận thư không còn quyền về ngân sách, hãy chọn người khác.');
    }
  }
  const cycleRoles = (await rolesWithPermission(c, 'budget_cycle.manage')).map((r) => r.code);
  if ([draftRole, publishRole].some((role) => role && !cycleRoles.includes(role))) {
    throw new HttpError(400, 'BAD_WORKFLOW', 'Vai trò tổng hợp, phát hành phải có quyền quản lý kỳ ngân sách.');
  }
  if (creatorRole && !(await rolesWithPermission(c, 'budget_plan.edit')).some((r) => r.code === creatorRole)) {
    throw new HttpError(400, 'BAD_WORKFLOW', 'Vai trò lập phiếu không có quyền lập ngân sách.');
  }
  if (confirmRole && !(await budgetSignerRoles(c)).some((r) => r.code === confirmRole)) {
    throw new HttpError(400, 'BAD_WORKFLOW', 'Vai trò đính bản ký phải là vai trò FAD ngân sách.');
  }
}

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
            userId: z.number().int().positive().nullish(), userIds: z.array(z.number().int().positive()).max(30).optional(), returnTo: z.string().max(60).optional(),
            allowSelf: z.boolean().optional(), allowRepeat: z.boolean().optional(), canAdjust: z.boolean().optional(),
            deadlineKey: z.enum(['departmentSubmit', 'fadReview', 'groupApproval', 'seniorApproval']).optional(),
            maxAmount: z.number().nullish(), onFail: z.enum(FAIL_MODES).optional(), externalRole: z.string().nullish(), part: z.enum(REVIEW_PARTS).optional(),
          }),
        ),
        options: optionsSchema.optional(),
      })
      .parse(req.body);
    const options = hasOptions(type) ? b.options || null : null;
    const allowed = FLOW_TYPES.includes(type) ? (await businessRoles(pool)).map((r) => r.code) : [];
    const error = validateSteps(type, b.steps, allowed, CONSULT_GROUPS.map((g) => g.code));
    if (error) throw new HttpError(400, 'BAD_WORKFLOW', error);
    await tx(async (c) => {
      await assertScope(c, type, b);
      for (const [i, s] of b.steps.entries()) {
        const holding = namedOn(s).length ? await roleHolders(c, s.role, null) : [];
        if (namedOn(s).some((id) => !holding.includes(id))) {
          throw new HttpError(400, 'BAD_WORKFLOW', `Bước ${i + 1}: người được chỉ định không giữ vai trò của bước.`);
        }
      }
      // Vai trò ghi nhận ký ngoài cũng cần quyền duyệt.
      for (const s of b.steps.filter((x) => x.part)) {
        const added = await grantPermissions(c, s.role, [`review.${s.part.toLowerCase()}`]);
        if (added.length) await audit(c, req.user.id, 'ROLE_UPDATE', 'role', s.role, null, { added, byWorkflow: auditId(type, b) });
      }
      for (const role of new Set(b.steps.filter((s) => !s.part).flatMap((s) => [s.role, s.externalRole]).filter(Boolean))) {
        const added = await grantApprove(c, role, permType(type));
        if (added.length) await audit(c, req.user.id, 'ROLE_UPDATE', 'role', role, null, { added, byWorkflow: auditId(type, b) });
      }
      if (options && type === 'budget_plan') await assertOptionRoles(c, options);
      const before = await currentSteps(c, type, b);
      await c.query(
        `INSERT INTO workflows (entity_type, scope_type, scope_value, steps, updated_by, options) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (entity_type, scope_type, scope_value)
         DO UPDATE SET steps = $4, updated_by = $5, updated_at = now(), options = COALESCE($6, workflows.options)`,
        [type, b.scopeType, b.scopeValue, JSON.stringify(b.steps), req.user.id, options && JSON.stringify(options)],
      );
      await audit(c, req.user.id, 'WORKFLOW_UPDATE', 'workflow', auditId(type, b), before, options ? { steps: b.steps, options } : b.steps);
    });
    res.json({ ok: true });
  }),
);

// Phòng ban đang thực sự dùng mẫu của phạm vi này: bỏ Phòng, Khối đã có mẫu cụ thể hơn.
async function divisionsUsing(c, type, { scopeType, scopeValue }) {
  if (!SCOPED_TYPES.includes(type)) return [null];
  const own = new Set((await listTemplates(c, type)).map((t) => `${t.scopeType}:${t.scopeValue}`));
  const all = (await c.query('SELECT code, group_name FROM public_divisions WHERE active ORDER BY code')).rows;
  return all.filter((d) => {
    if (scopeType === 'DIVISION') return d.code === scopeValue;
    if (own.has(`DIVISION:${d.code}`)) return false;
    return scopeType === 'GROUP' ? d.group_name === scopeValue : !own.has(`GROUP:${d.group_name}`);
  }).map((d) => d.code);
}

// Ai đang giữ từng vai trò duyệt, để quản trị soát luồng trước khi lưu.
workflowRouter.get(
  '/workflows/:type/holders',
  requirePermission('workflow.configure'),
  h(async (req, res) => {
    const { type } = req.params;
    if (!FLOW_TYPES.includes(type)) throw new HttpError(400, 'BAD_TYPE', 'Loại hồ sơ không hợp lệ.');
    const scope = scopeSchema.parse(req.query);
    const divisions = await divisionsUsing(pool, type, scope);
    const users = (await pool.query('SELECT id, full_name AS "fullName" FROM public_users')).rows;
    const names = new Map(users.map((u) => [u.id, u.fullName.replace(/\s*\(.*\)$/, '')]));
    const holdersIn = async (role, division) => (await roleHolders(pool, role, division)).map((id) => names.get(id)).filter(Boolean).sort();
    const holders = {};
    // Danh sách người chọn được cho bước chỉ định.
    const members = {};
    for (const { code } of await businessRoles(pool)) {
      members[code] = (await roleHolders(pool, code, null)).filter((id) => names.has(id))
        .map((id) => ({ id, name: names.get(id) })).sort((a, b) => a.name.localeCompare(b.name));
      holders[code] = [];
      for (const division of divisions) holders[code].push({ division, names: await holdersIn(code, division) });
    }
    // Phiếu dự toán: ai lập ở từng Phòng ban, ai xác nhận bản ký, theo từng vai trò chọn được.
    let creators = null;
    let confirmers = null;
    let cycleHolders = null;
    // Người chọn được cho từng bước ngoài các bước duyệt.
    let actors = null;
    if (type === 'budget_plan') {
      creators = {};
      for (const { code } of await rolesWithPermission(pool, 'budget_plan.edit')) {
        creators[code] = [];
        for (const division of divisions) creators[code].push({ division, names: await holdersIn(code, division) });
      }
      confirmers = {};
      for (const { code } of await budgetSignerRoles(pool)) confirmers[code] = await holdersIn(code, null);
      cycleHolders = {};
      for (const { code } of await rolesWithPermission(pool, 'budget_cycle.manage')) cycleHolders[code] = await holdersIn(code, null);
      actors = {};
      for (const [key, permission] of Object.entries(PERSON_STEPS)) {
        actors[key] = (await usersWith(pool, permission)).filter((id) => names.has(id))
          .map((id) => ({ id, name: names.get(id) })).sort((a, b) => a.name.localeCompare(b.name));
      }
      actors.notifyUserIds = (await mailCandidates(pool)).filter((id) => names.has(id))
        .map((id) => ({ id, name: names.get(id) })).sort((a, b) => a.name.localeCompare(b.name));
    }
    res.json({ holders, members, confirmers, creators, cycleHolders, actors });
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
