// Dòng ngân sách cho form đề nghị điều chỉnh và phạm vi khi lập. Chạy: node --test test/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const router = () => {
  const own = [];
  const stack = [];
  const r = { own, use: (...fns) => stack.push(...fns) };
  for (const m of ['get', 'post', 'put', 'delete']) r[m] = (path, ...fns) => own.push({ method: m.toUpperCase(), path, handlers: [...stack, ...fns] });
  return r;
};
// zod giả: parse trả nguyên body, các phương thức khác trả về chính nó.
const schema = () => new Proxy(function () {}, {
  get: (_t, k) => (k === 'then' ? undefined : k === 'parse' ? (x) => x : schema()),
  apply: () => schema(),
});

// Dòng 1 thuộc DM-IT, dòng 2 thuộc DM-OPS.
const LINES = { 1: 'DM-IT', 2: 'DM-OPS' };
const calls = [];
const query = async (sql, params) => {
  calls.push({ sql, params });
  if (/SELECT p\.division FROM budget_lines/.test(sql)) return { rows: [{ division: LINES[params[0]] }] };
  return { rows: [] };
};

const stubs = {
  express: { Router: router },
  zod: { z: schema(), ZodError: class {} },
  pg: { Pool: class { query(...a) { return query(...a); } async connect() { return { query, release() {} }; } } },
  bcryptjs: {},
  jsonwebtoken: {},
};
const load = Module._load;
Module._load = function (name, ...rest) {
  return Object.prototype.hasOwnProperty.call(stubs, name) ? stubs[name] : load.call(this, name, ...rest);
};
process.env.DATABASE_URL ||= 'postgres://test';
process.env.JWT_SECRET ||= 'test-secret-test-secret-test-secret';

const { adjustmentsRouter } = require('../src/modules/budget/adjustments');

const user = (extra = {}) => ({
  id: 1, permissions: ['budget_adjustment.create'], divisions: ['DM-IT'], readAll: false, delegatedDivisions: [], ...extra,
});

// Chạy middleware phân quyền rồi handler; trả về dữ liệu hoặc lỗi.
async function call(method, path, u, body) {
  const route = adjustmentsRouter.own.find((r) => r.method === method && r.path === path);
  const guards = route.handlers.slice(0, -1).filter((f) => f.name !== 'authenticate');
  const req = { user: u, body, params: {}, query: {} };
  for (const guard of guards) {
    let error;
    guard(req, {}, (e) => { error = e; });
    if (error) return { error };
  }
  return new Promise((resolve) => {
    const res = { status: () => res, json: (data) => resolve({ data }) };
    route.handlers.at(-1)(req, res, (error) => resolve({ error }));
  });
}

const linesParam = async (u) => {
  calls.length = 0;
  await call('GET', '/lines', u);
  return calls[0].params[0];
};

test('chỉ người có quyền lập đề nghị gọi được danh sách dòng', async () => {
  assert.equal((await call('GET', '/lines', user())).error, undefined);
  const other = user({ permissions: ['budget_control.view', 'budget_adjustment.view'] });
  assert.equal((await call('GET', '/lines', other)).error.code, 'FORBIDDEN_ROLE');
});

test('danh sách dòng giới hạn theo Phòng ban, ủy quyền không mở thêm, readAll thấy tất cả', async () => {
  assert.deepEqual(await linesParam(user()), ['DM-IT']);
  assert.deepEqual(await linesParam(user({ delegatedDivisions: ['DM-OPS'], delegatedReadAll: true })), ['DM-IT']);
  assert.deepEqual(await linesParam(user({ divisions: [] })), []);
  assert.equal(await linesParam(user({ readAll: true })), null);
});

const refused = [
  ['bổ sung vào Phòng ban khác', { type: 'SUPPLEMENT', targetLineId: 2 }],
  ['giảm của Phòng ban khác', { type: 'ADJUST', sourceLineId: 2 }],
  ['điều chuyển từ Phòng ban khác', { type: 'TRANSFER', sourceLineId: 2, targetLineId: 1 }],
  ['điều chuyển sang Phòng ban khác', { type: 'TRANSFER', sourceLineId: 1, targetLineId: 2 }],
];

for (const [name, body] of refused) {
  test(`chặn ${name}`, async () => {
    for (const path of ['/', '/route-preview']) {
      calls.length = 0;
      const out = await call('POST', path, user(), { ...body, amount: 10, reason: 'x' });
      assert.equal(out.error?.code, 'FORBIDDEN_SCOPE', path);
      assert.ok(!calls.some((c) => /INSERT INTO/.test(c.sql)));
    }
  });
}

test('chặn điều chuyển giữa hai Phòng ban, kể cả vai trò xem toàn công ty', async () => {
  const wide = user({ readAll: true, writeAll: true, divisions: ['DM-IT', 'DM-OPS'] });
  for (const path of ['/', '/route-preview']) {
    calls.length = 0;
    const out = await call('POST', path, wide, { type: 'TRANSFER', sourceLineId: 1, targetLineId: 2, amount: 10, reason: 'x' });
    assert.equal(out.error?.code, 'DIVISION_MISMATCH', path);
    assert.ok(!calls.some((c) => /INSERT INTO/.test(c.sql)));
  }
});
