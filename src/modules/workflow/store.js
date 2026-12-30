const { config } = require('../../shared/config');
const { HttpError } = require('../../shared/http');
const { roleHolders } = require('../identity/index');
const { MESSAGES, buildFlow, defaultSteps, evaluate, pickTemplate, planOptions, stamp, withKinds } = require('./engine');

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
async function getPlanOptions(c, context) {
  return planOptions(pickTemplate(await listTemplates(c, 'budget_plan'), context)?.options);
}

// Vai trò có nằm trong bất kỳ mẫu nào không.
async function usesRole(c, type, role) {
  const all = [await getSteps(c, type), ...(await listTemplates(c, type)).map((t) => t.steps)];
  return all.some((steps) => steps.some((s) => s.role === role));
}

// Bước nào không có ai ngoài người lập thì bỏ qua (nếu được phép) hoặc chặn gửi.
async function withApprovers(c, flow, { division, creatorIds = [] }) {
  const kept = [];
  for (const step of flow) {
    const holders = await roleHolders(c, step.role, division);
    if (holders.some((id) => !creatorIds.includes(id) && (!step.userId || step.userId === id))) kept.push(step);
    else if (!step.optional) {
      throw new HttpError(409, 'NO_APPROVER', step.userId
        ? `Bước "${step.name}": người được chỉ định không đủ điều kiện duyệt cho Phòng ban ${division} (không còn giữ vai trò, hoặc là người lập). Nhờ quản trị sửa luồng.`
        : `Bước "${step.name}" chưa có người đủ điều kiện duyệt cho Phòng ban ${division}.`);
    }
  }
  return kept;
}

// context: số tiền, hoặc {amount, division, groupName, hasNew, consultGroups, creatorIds}.
async function startFlow(c, type, context) {
  const ctx = typeof context === 'number' ? { amount: context } : context;
  const template = pickTemplate(await listTemplates(c, type), ctx);
  let flow = buildFlow(template?.steps || fallback(type), ctx);
  if (ctx.division) flow = await withApprovers(c, flow, ctx);
  return stamp(flow, 0);
}

// Trả về id người ủy quyền nếu duyệt thay, ngược lại null.
function assertCanDecide(flow, index, user, ctx) {
  const { code, onBehalfOf } = evaluate(flow, index, user, ctx);
  if (code) throw new HttpError(code === 'BAD_STATE' ? 409 : 403, code, MESSAGES[code]);
  return onBehalfOf;
}

module.exports = { assertCanDecide, getPlanOptions, getSteps, listTemplates, startFlow, usesRole };
