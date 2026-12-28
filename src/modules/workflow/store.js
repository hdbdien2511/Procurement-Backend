const { config } = require('../../shared/config');
const { HttpError } = require('../../shared/http');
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

module.exports = { assertCanDecide, getSteps, startFlow };
