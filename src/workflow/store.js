const { config } = require('../config');
const { HttpError } = require('../http');
const { MESSAGES, buildFlow, defaultSteps, evaluate, withKinds } = require('./engine');

async function getSteps(c, type) {
  const r = await c.query('SELECT steps FROM workflows WHERE entity_type = $1', [type]);
  return r.rows[0] ? withKinds(r.rows[0].steps) : defaultSteps(type, config.adHocThreshold);
}

async function startFlow(c, type, amount) {
  return buildFlow(await getSteps(c, type), amount);
}

// Trả về id người ủy quyền nếu duyệt thay, ngược lại null.
function assertCanDecide(flow, index, user, ctx) {
  const { code, onBehalfOf } = evaluate(flow, index, user, ctx);
  if (code) throw new HttpError(code === 'BAD_STATE' ? 409 : 403, code, MESSAGES[code]);
  return onBehalfOf;
}

// Vai trò nghiệp vụ đang có quyền duyệt loại hồ sơ, dùng cho cấu hình luồng.
async function approverRoles(c, type) {
  const r = await c.query(
    `SELECT r.code, r.name FROM roles r JOIN role_permissions p ON p.role_code = r.code
     WHERE p.permission_code = $1 AND r.active AND NOT r.is_system ORDER BY r.code`,
    [`${type}.approve`],
  );
  return r.rows;
}

module.exports = { approverRoles, assertCanDecide, getSteps, startFlow };
