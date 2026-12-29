// Nạp app.js với thư viện giả, để kiểm tra quyền của từng route mà không cần npm install hay PostgreSQL.
const Module = require('module');

const routes = [];
const noop = () => (_req, _res, next) => next && next();

function router() {
  const own = [];
  const stack = [];
  const r = { own, use: (...fns) => { stack.push(...fns); return r; } };
  for (const m of ['get', 'post', 'put', 'delete']) {
    r[m] = (path, ...handlers) => { own.push({ method: m.toUpperCase(), path, handlers: [...stack, ...handlers] }); return r; };
  }
  return r;
}

const express = () => {
  const app = router();
  app.disable = () => {};
  app.use = (path, sub) => {
    if (typeof path === 'string' && sub && sub.own) {
      for (const x of sub.own) routes.push({ ...x, path: (path + x.path).replace(/\/$/, '') });
    }
  };
  return app;
};
express.Router = router;
express.json = noop;

// zod giả: mọi phương thức trả về chính nó.
const chain = () => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : chain()), apply: () => chain() });

const stubs = {
  express,
  helmet: noop,
  cors: noop,
  zod: { z: chain(), ZodError: class {} },
  pg: { Pool: class { query() { throw new Error('no database in tests'); } } },
  bcryptjs: { hashSync: () => '', hash: async () => '', compare: async () => false },
  jsonwebtoken: {},
};

const load = Module._load;
Module._load = function (name, ...rest) {
  return Object.prototype.hasOwnProperty.call(stubs, name) ? stubs[name] : load.call(this, name, ...rest);
};

process.env.DATABASE_URL ||= 'postgres://test';
process.env.JWT_SECRET ||= 'test-secret-test-secret-test-secret';

require('../src/app');

// Chạy các middleware phân quyền (bỏ authenticate và handler cuối), trả về true nếu lọt qua.
function allows(route, user, params = {}) {
  const guards = route.handlers.slice(0, -1).filter((f) => f.name !== 'authenticate');
  return guards.every((guard) => {
    let passed = false;
    guard({ user, headers: {}, params }, {}, (err) => { passed = !err; });
    return passed;
  });
}

const isProtected = (route) => route.handlers.some((f) => f.name === 'authenticate');

module.exports = { allows, isProtected, routes };
