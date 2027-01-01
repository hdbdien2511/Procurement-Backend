const { config } = require('../../shared/config');
const { HttpError } = require('../../shared/http');
const { roleHolders } = require('../identity/index');
const { MESSAGES, REVIEW_TYPES, buildFlow, defaultSteps, evaluate, namedOn, pickTemplate, planOptions, selfAllowed, stamp, withKinds } = require('./engine');

async function listTemplates(c, type) {
  const r = await c.query(
    `SELECT scope_type AS "scopeType", scope_value AS "scopeValue", steps, options FROM workflows
     WHERE entity_type = $1 ORDER BY scope_type, scope_value`,
    [type],
  );
  return r.rows.map((t) => ({ ...t, steps: withKinds(t.steps) }));
}

const fallback = (type) => defaultSteps(type, config.adHocThreshold);

// Mẫu mặc định của loại hồ sơ.
async function getSteps(c, type) {
  return pickTemplate(await listTemplates(c, type))?.steps || fallback(type);
}

// Cấu hình bước Lập, Phê duyệt áp dụng cho một hồ sơ; context: {division, groupName}.
async function getOptions(c, type, context) {
  // Hồ sơ gửi mới luôn phê duyệt trên hệ thống; ký ngoài ghi nhận theo từng bước.
  return { ...planOptions(pickTemplate(await listTemplates(c, type), context)?.options), approval: 'SYSTEM', confirmRole: null };
}
const getPlanOptions = (c, context) => getOptions(c, 'budget_plan', context);

// Số bước cấu hình áp dụng cho một hồ sơ; context.amount có thì xét cả ngưỡng số tiền.
async function stepCount(c, type, context) {
  const steps = pickTemplate(await listTemplates(c, type), context)?.steps || fallback(type);
  return context.amount === undefined ? steps.filter((s) => !s.part).length : buildFlow(steps, context).length;
}

// Các bước rà soát cấu hình cho một hồ sơ.
async function reviewSteps(c, type, context) {
  const steps = pickTemplate(await listTemplates(c, type), context)?.steps || fallback(type);
  return steps.filter((s) => s.part);
}

// Người giữ vai trò của một bước trong Phòng ban; bước chỉ định người thì chỉ người đó.
async function roleStepHolders(c, step, division) {
  return (await roleHolders(c, step.role, namedOn(step).length ? null : division)).filter((id) => !namedOn(step).length || namedOn(step).includes(id));
}

// Các bước dự kiến khi chưa biết giá trị hồ sơ, kèm tên người đủ điều kiện.
async function previewSteps(c, type, context, requesterId) {
  const template = pickTemplate(await listTemplates(c, type), context);
  const raw = template?.steps || fallback(type);
  // Xem trước hiện cả hai nhánh, nên bỏ điều kiện số tiền khi dựng.
  const flow = buildFlow(raw.map((s) => ({ ...s, minAmount: null, maxAmount: null })), { amount: 0 });
  const users = (await c.query('SELECT id, full_name AS "fullName" FROM public_users')).rows;
  const names = new Map(users.map((u) => [u.id, u.fullName.replace(/\s*\(.*\)$/, '')]));
  const out = [];
  for (const step of flow) {
    const people = (await roleStepHolders(c, step, context.division)).filter((id) => id !== requesterId).map((id) => names.get(id)).filter(Boolean);
    if (!people.length && step.optional) continue;
    out.push({ id: step.id, name: step.name, role: step.role, slaDays: step.slaDays, minAmount: raw.find((s) => s.id === step.id)?.minAmount ?? null,
      maxAmount: raw.find((s) => s.id === step.id)?.maxAmount ?? null, people });
  }
  return out;
}

// Mọi mẫu của các loại được hỏi, cho màn hình tổng quan. Loại chưa cấu hình thì trả mẫu mặc định của hệ thống.
async function allTemplates(c, types) {
  const rows = (await c.query(
    `SELECT w.entity_type AS "type", w.scope_type AS "scopeType", w.scope_value AS "scopeValue", w.steps, w.options,
            w.updated_at AS "updatedAt", u.full_name AS "updatedByName"
     FROM workflows w LEFT JOIN public_users u ON u.id = w.updated_by ORDER BY w.scope_type, w.scope_value`,
  )).rows;
  return types.flatMap((type) => {
    const own = rows.filter((r) => r.type === type);
    const missing = own.some((r) => r.scopeType === 'DEFAULT') ? [] : [{ type, scopeType: 'DEFAULT', scopeValue: '', steps: fallback(type) }];
    return [...missing, ...own].map((r) => ({ ...r, steps: withKinds(r.steps) }));
  });
}

// Vai trò có nằm trong bất kỳ mẫu nào không.
async function usesRole(c, type, role) {
  const all = [await getSteps(c, type), ...(await listTemplates(c, type)).map((t) => t.steps)];
  return all.some((steps) => steps.some((s) => s.role === role));
}

// Bước nào không có ai ngoài người lập thì bỏ qua (nếu được phép) hoặc chặn gửi.
async function withApprovers(c, flow, { division, creatorIds = [] }, type) {
  const kept = [];
  for (const step of flow) {
    const holders = await roleHolders(c, step.role, namedOn(step).length ? null : division);
    if (holders.some((id) => (selfAllowed(type, step) || !creatorIds.includes(id)) && (!namedOn(step).length || namedOn(step).includes(id)))) kept.push(step);
    else if (!step.optional) {
      const where = division ? ` cho Phòng ban ${division}` : '';
      throw new HttpError(409, 'NO_APPROVER', namedOn(step).length
        ? `Bước "${step.name}": người được chỉ định không đủ điều kiện duyệt${where} (không còn giữ vai trò, hoặc là người lập). Nhờ quản trị sửa luồng.`
        : `Bước "${step.name}" chưa có người đủ điều kiện duyệt${where}.`);
    }
  }
  return kept;
}

// context: số tiền, hoặc {amount, division, groupName, hasNew, consultGroups, creatorIds}.
async function startFlow(c, type, context) {
  const ctx = typeof context === 'number' ? { amount: context } : context;
  const template = pickTemplate(await listTemplates(c, type), ctx);
  let flow = buildFlow(template?.steps || fallback(type), ctx);
  if (ctx.division || ctx.requireHolders) flow = await withApprovers(c, flow, ctx, type);
  // Mọi bước đều bị điều kiện loại ra thì không để hồ sơ tự qua mà không ai duyệt.
  if (!flow.length && !REVIEW_TYPES.includes(type)) {
    throw new HttpError(409, 'NO_STEP', 'Không bước nào trong luồng áp dụng cho hồ sơ này. Nhờ quản trị sửa luồng.');
  }
  return stamp(flow, 0);
}

// Trả về id người ủy quyền nếu duyệt thay, ngược lại null.
function assertCanDecide(flow, index, user, ctx) {
  const { code, onBehalfOf } = evaluate(flow, index, user, ctx);
  if (code) throw new HttpError(code === 'BAD_STATE' ? 409 : 403, code, MESSAGES[code]);
  return onBehalfOf;
}

module.exports = { allTemplates, assertCanDecide, getOptions, getPlanOptions, getSteps, listTemplates, previewSteps, reviewSteps, roleStepHolders, startFlow, stepCount, usesRole };
