const { config } = require('../config');
const { HttpError } = require('../http');
const { MESSAGES, blockReason, buildFlow, defaultSteps } = require('./engine');

async function getSteps(c, type) {
  const r = await c.query('SELECT steps FROM workflows WHERE entity_type = $1', [type]);
  return r.rows[0] ? r.rows[0].steps : defaultSteps(type, config.adHocThreshold);
}

async function startFlow(c, type, amount) {
  return buildFlow(await getSteps(c, type), amount);
}

function assertCanDecide(flow, index, user, ctx) {
  const code = blockReason(flow, index, user, ctx);
  if (code) throw new HttpError(code === 'BAD_STATE' ? 409 : 403, code, MESSAGES[code]);
}

module.exports = { assertCanDecide, getSteps, startFlow };
