const test = require('node:test');
const assert = require('node:assert/strict');
const { planImport } = require('../src/modules/catalog/main-item-rules');

const items = [{ name: 'Phần mềm', active: true }, { name: 'Cũ', active: false }];
const codes = [{ code: 'SW_1', mainItem: 'Phần mềm' }, { code: 'SW_2', mainItem: null }, { code: 'OLD_1', mainItem: 'Cũ' }];
const row = (mainItem, costCode = '', n = 2) => ({ row: n, mainItem, costCode });
const statuses = (plan) => plan.results.map((r) => r.status);

test('nạp Main Item: gán, chuyển, giữ nguyên, tạo mới', () => {
  const plan = planImport([
    row(' phần  mềm ', 'sw_2'), row('Phần cứng', 'SW_1'), row('Cũ', 'old_1'), row('Dịch vụ'), row('dịch vụ'),
  ], items, codes);
  assert.deepEqual(statuses(plan), ['assign', 'move', 'same', 'create', 'exists']);
  assert.deepEqual(plan.newItems, ['Phần cứng', 'Dịch vụ']);
  assert.deepEqual(plan.moves, [{ code: 'SW_2', to: 'Phần mềm' }, { code: 'SW_1', to: 'Phần cứng' }]);
});

test('nạp Main Item: dòng lỗi không tạo, không chuyển gì', () => {
  const plan = planImport([
    row('', 'SW_1'), row('Mới', 'KHONG_CO'), row('Cũ', 'SW_1'), row('A', 'SW_2'), row('B', 'SW_2'),
  ], items, codes);
  assert.deepEqual(statuses(plan), ['error', 'error', 'error', 'error', 'error']);
  assert.deepEqual(plan.newItems, []);
  assert.deepEqual(plan.moves, []);
});
