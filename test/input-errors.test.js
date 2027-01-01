// Dữ liệu vào sai phải ra 400, không phải 500; lỗi lập trình vẫn là 500.
const test = require('node:test');
const assert = require('node:assert');
const { routes } = require('./harness');
const { errorHandler } = require('../src/shared/http');
const { isIsoDate } = require('../src/shared/dates');
const { parseDeadlines } = require('../src/modules/budget/cycle-rules');
const { toDate } = require('../src/modules/contracts/import-rules');

function statusOf(err) {
  const saved = { warn: console.warn, error: console.error };
  const logged = [];
  console.warn = console.error = (...args) => logged.push(args);
  let status;
  const res = { status: (s) => { status = s; return res; }, json: () => res };
  try {
    errorHandler(err, { method: 'GET', originalUrl: '/x' }, res);
  } finally {
    Object.assign(console, saved);
  }
  return { status, logged };
}
const pgError = (code) => Object.assign(new Error('pg'), { code });

test('lỗi dữ liệu của PostgreSQL thành 400 và vẫn ghi log', () => {
  for (const code of ['22001', '22003', '22007', '22008', '22021', '22P02', '22P05']) {
    const { status, logged } = statusOf(pgError(code));
    assert.equal(status, 400, code);
    assert.equal(logged.length, 1, code);
  }
});

test('lỗi lập trình, ràng buộc CHECK và lỗi lạ vẫn là 500', () => {
  for (const err of [pgError('22012'), pgError('23514'), pgError('42703'), new TypeError('x'), Object.assign(new Error('x'), { status: 400 })]) {
    assert.equal(statusOf(err).status, 500, err.code || err.name);
  }
});

test('JSON hỏng và đường dẫn mã hóa sai không thành 500', () => {
  assert.equal(statusOf(Object.assign(new SyntaxError('x'), { status: 400, type: 'entity.parse.failed' })).status, 400);
  assert.equal(statusOf(Object.assign(new URIError('x'), { status: 400 })).status, 400);
  assert.equal(statusOf(Object.assign(new Error('x'), { status: 413, type: 'entity.too.large' })).status, 413);
});

test('chỉ nhận ngày có thật', () => {
  assert.ok(isIsoDate('2028-02-29'));
  for (const bad of ['2027-02-29', '2027-02-30', '2027-13-01', '0000-01-01', '2027-1-1', '', null]) assert.ok(!isIsoDate(bad), String(bad));
  assert.equal(toDate('30/02/2027'), undefined);
  assert.equal(toDate('0000-01-01'), undefined);
  assert.ok(parseDeadlines({ fadReview: '2027-13-01' }).error);
});

// Bản nháp của FAD bị chặn theo mã phiếu dù mã được viết kiểu khác.
test('mọi cách viết mã phiếu đều qua bước kiểm bản nháp', async () => {
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/budget-plans/:id');
  const guard = route.handlers[1];
  const run = (path) => new Promise((resolve) => guard({ path, user: { permissions: [] } }, {}, (err) => resolve(Boolean(err))));
  // Không có DB trong kiểm thử: có truy vấn thì next nhận lỗi.
  for (const path of ['/1', '/0000000001', '/1.0', '/0x1', '/%31', '/%201/history']) assert.equal(await run(path), true, path);
  for (const path of ['/consolidated', '/', '/99999999999', '/%E0%A4%A']) assert.equal(await run(path), false, path);
});
