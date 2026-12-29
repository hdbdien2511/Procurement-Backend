const test = require('node:test');
const assert = require('node:assert/strict');
require('./harness');
const { handle, respond } = require('../src/modules/platform/feedback-flow');

const at = (status) => ({ status });
const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

test('kết thúc xử lý phải có loại kết quả và nội dung công khai', () => {
  assert.equal(code(() => handle(at('IN_PROGRESS'), { status: 'RESOLVED', note: 'xong' })), 'RESOLUTION_TYPE');
  assert.equal(code(() => handle(at('IN_PROGRESS'), { status: 'RESOLVED', resolutionType: 'FIXED', note: ' ' })), 'RESOLUTION_REQUIRED');
  assert.equal(code(() => handle(at('NEW'), { status: 'REJECTED', resolutionType: 'FIXED', note: 'x' })), 'RESOLUTION_TYPE');
  assert.equal(code(() => handle(at('NEW'), { status: 'NEED_INFO', note: 'x', internal: true })), 'PUBLIC_REQUIRED');
  assert.equal(handle(at('NEW'), { status: 'RESOLVED', resolutionType: 'GUIDED', note: 'x' }).changed, true);
});

test('không nhảy trạng thái sai luồng', () => {
  assert.equal(code(() => handle(at('NEW'), { status: 'CLOSED' })), 'BAD_TRANSITION');
  assert.equal(code(() => handle(at('CLOSED'), { status: 'RESOLVED' })), 'BAD_TRANSITION');
  assert.equal(handle(at('NEW'), { status: 'NEW', note: 'ghi chú', internal: true }).changed, false);
});

test('người gửi bổ sung, xác nhận, mở lại', () => {
  assert.equal(respond(at('NEED_INFO'), 'comment', 'đây').status, 'IN_PROGRESS');
  assert.equal(respond(at('RESOLVED'), 'confirm').status, 'CLOSED');
  assert.equal(respond(at('CLOSED'), 'reopen', 'còn lỗi').status, 'IN_PROGRESS');
  assert.equal(code(() => respond(at('RESOLVED'), 'reopen', '')), 'NOTE_REQUIRED');
  assert.equal(code(() => respond(at('NEW'), 'confirm')), 'BAD_TRANSITION');
  assert.equal(code(() => respond(at('CLOSED'), 'comment', 'x')), 'CLOSED');
});
