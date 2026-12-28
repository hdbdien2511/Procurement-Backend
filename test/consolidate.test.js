const test = require('node:test');
const assert = require('node:assert');
const { consolidate } = require('../src/modules/budget/consolidate');

test('tổng hợp theo Phòng ban, mã chi phí và chỉ ra nơi chưa nộp', () => {
  const r = consolidate(
    [{ code: 'ITD', groupName: 'CNTT' }, { code: 'ADM' }],
    [{ id: 1, division: 'ITD', status: 'APPROVED', total: 30 }],
    [{ division: 'ITD', costCode: 'B', amount: 20 }, { division: 'ITD', costCode: 'A', amount: 10 }],
  );
  assert.equal(r.total, 30);
  assert.equal(r.totals.APPROVED, 30);
  assert.deepEqual(r.missing, ['ADM']);
  assert.deepEqual(r.byCostCode.map((x) => x.costCode), ['A', 'B']);
});
