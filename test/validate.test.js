const test = require('node:test');
const assert = require('node:assert');
const { codeErrors, missingCodes, sumMonths } = require('../src/modules/budget/validate');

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

test('số tiền cả năm là tổng 12 tháng, làm tròn 2 số lẻ', () => {
  assert.equal(sumMonths([0.1, 0.2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 0.3);
});

test('chỉ báo thiếu mã chưa có trong Danh mục, mỗi mã một lần', () => {
  const rows = [
    { costCode: 'C1', costCenter: 'CC' },
    { costCode: 'N.1', costCenter: 'NEWCC', costName: 'Mã mới', budgetLevel: '01. Nhóm', expenseType: 'NEW' },
    { costCode: 'N.1', costCenter: 'NEWCC' },
  ];
  assert.deepEqual(missingCodes(rows, codes), {
    costCodes: [{ code: 'N.1', name: 'Mã mới', budgetLevel: '01. Nhóm', expenseType: 'NEW' }],
    costCenters: ['NEWCC'],
  });
});
