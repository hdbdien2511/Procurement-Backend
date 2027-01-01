// Đính chính ngược: bổ sung áp ngay, sửa giá trị, nhà cung cấp, mã L8 phải chờ duyệt.
require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { changesOf, fromCase, holdBack } = require('../src/modules/contracts/correction-rules');

const base = fromCase({ title: 'HĐ', division: 'IT', supplierName: 'A', amount: 100, signedAmount: null, currency: 'VND', signer: null, budgetCode: 'SW_1' });

test('phân biệt bổ sung, sửa thường và đính chính phải duyệt', () => {
  const data = { ...base, signerPartner: 'Ông B', title: 'HĐ mới', amount: 120, l8Codes: ['HW_2'] };
  const changes = changesOf(base, data);
  assert.deepEqual(changes.map((x) => [x.field, x.supplement, x.approval]), [
    ['amount', false, true], ['l8Codes', false, true], ['title', false, false], ['signerPartner', true, false],
  ]);
  const held = holdBack(data, changes);
  assert.deepEqual([held.amount, held.l8Codes, held.title, held.signerPartner], [100, ['SW_1'], 'HĐ mới', 'Ông B']);
});

test('điền ô còn trống thì không phải duyệt; không đổi thì không ghi', () => {
  const blank = { ...base, l8Codes: [], amount: 0 };
  assert.ok(changesOf(blank, { ...base }).every((x) => x.supplement && !x.approval));
  assert.deepEqual(changesOf(base, { ...base, signerHsc: '', l10Codes: [] }), []);
});
