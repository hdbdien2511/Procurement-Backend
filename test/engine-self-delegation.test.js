const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../src/modules/workflow/engine');

const flow = [{ id: 's1', role: 'BUDGET_OWNER', kind: 'CONTROL' }];
const ctx = (creatorIds) => ({ creatorIds, division: 'ITD', type: 'budget_plan' });
const owner = { id: 1, roles: ['BUDGET_OWNER'], divisions: ['ITD'], rolePerms: { BUDGET_OWNER: ['budget_plan.approve'] } };
const delegate = {
  id: 2, roles: ['REQUESTER'], divisions: ['ITD'], rolePerms: { BUDGET_OWNER: ['budget_plan.approve'] },
  delegations: [{ fromUserId: 1, role: 'BUDGET_OWNER', divisions: ['ITD'] }],
};

test('GĐNV tự kiểm soát phiếu mình lập', () => {
  assert.equal(evaluate(flow, 0, owner, ctx([1])).code, null);
});

test('người lập nhận ủy quyền không tự qua bước kiểm soát', () => {
  assert.equal(evaluate(flow, 0, delegate, ctx([2])).code, 'SELF_APPROVAL');
});

test('người được ủy quyền vẫn duyệt phiếu do người khác lập, kể cả do GĐNV lập', () => {
  assert.equal(evaluate(flow, 0, delegate, ctx([3])).code, null);
  assert.equal(evaluate(flow, 0, delegate, ctx([1])).code, null);
});
