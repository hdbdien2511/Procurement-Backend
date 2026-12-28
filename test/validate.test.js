const test = require('node:test');
const assert = require('node:assert');
const { codeErrors } = require('../src/budget/validate');

const codes = {
  divisions: new Set(['ITD', 'ADM']),
  costCodes: new Set(['C1', 'C2']),
  costCenters: new Set(['CC']),
  projects: new Set(),
  allowed: new Map([['ITD', new Set(['C1'])]]),
};
const line = (costCode) => ({ costCode, costCenter: 'CC' });

test('mã chi phí phải thuộc Phòng ban đã khai danh sách', () => {
  assert.deepEqual(codeErrors(codes, 'ITD', line('C1')), []);
  assert.match(codeErrors(codes, 'ITD', line('C2'))[0], /không thuộc Phòng ban ITD/);
  assert.deepEqual(codeErrors(codes, 'ADM', line('C2')), []);
});
