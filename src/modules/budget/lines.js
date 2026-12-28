const { activeCodes } = require('../catalog/index');
const { HttpError } = require('../../shared/http');
const { codeErrors, lineKey } = require('./validate');

async function assertLines(c, division, lines) {
  const codes = await activeCodes(c);
  const seen = new Map();
  lines.forEach((line, i) => {
    const errors = codeErrors(codes, division, line);
    if (errors.length) throw new HttpError(400, 'INVALID_CODE', `Dòng ${i + 1}: ${errors.join('; ')}.`);
    const key = lineKey(codes, line);
    if (seen.has(key)) {
      throw new HttpError(409, 'DUPLICATE_LINE', `Dòng ${i + 1} trùng mã chi phí, Cost Center, dự án, BAU/NEW với dòng ${seen.get(key) + 1}.`);
    }
    seen.set(key, i);
  });
}

module.exports = { assertLines };
