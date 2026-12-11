const { HttpError } = require('../http');

const lineKey = (l) => `${l.costCode}|${l.costCenter}|${l.projectCode || ''}`;

async function activeCodes(c) {
  const get = async (table) =>
    new Set((await c.query(`SELECT code FROM ${table} WHERE active`)).rows.map((r) => r.code));
  return {
    divisions: await get('divisions'),
    costCodes: await get('cost_codes'),
    costCenters: await get('cost_centers'),
    projects: await get('projects'),
  };
}

function codeErrors(codes, division, line) {
  const errors = [];
  if (!codes.divisions.has(division)) errors.push(`Khối ${division} không có hoặc đã ngừng dùng`);
  if (!codes.costCodes.has(line.costCode)) errors.push(`Mã chi phí ${line.costCode} không có hoặc đã ngừng dùng`);
  if (!codes.costCenters.has(line.costCenter)) errors.push(`Cost Center ${line.costCenter} không có hoặc đã ngừng dùng`);
  if (line.projectCode && !codes.projects.has(line.projectCode)) {
    errors.push(`Dự án ${line.projectCode} không có hoặc đã ngừng dùng`);
  }
  return errors;
}

async function assertLines(c, division, lines) {
  const codes = await activeCodes(c);
  const seen = new Map();
  lines.forEach((line, i) => {
    const errors = codeErrors(codes, division, line);
    if (errors.length) throw new HttpError(400, 'INVALID_CODE', `Dòng ${i + 1}: ${errors.join('; ')}.`);
    const key = lineKey(line);
    if (seen.has(key)) {
      throw new HttpError(409, 'DUPLICATE_LINE', `Dòng ${i + 1} trùng mã chi phí, Cost Center, dự án với dòng ${seen.get(key) + 1}.`);
    }
    seen.set(key, i);
  });
}

module.exports = { activeCodes, assertLines, codeErrors, lineKey };
