const test = require('node:test');
const assert = require('node:assert');
const { clientIp, createLoginLimiter } = require('../src/modules/identity/login-limit');

const limiter = (opts) => createLoginLimiter({ windowMs: 1000, perUser: 3, perIp: 5, ...opts });
const blocked = (l, ip, user) => l.attempt(ip, user).retryAfter > 0;

test('chặn theo cặp IP + tên, không phân biệt hoa thường', () => {
  const l = limiter();
  for (const u of ['an', 'AN', 'An']) assert.ok(!blocked(l, '1.1.1.1', u));
  assert.ok(blocked(l, '1.1.1.1', 'aN'));
  assert.ok(!blocked(l, '1.1.1.1', 'binh'), 'người khác cùng NAT vẫn đăng nhập được');
  assert.ok(!blocked(l, '2.2.2.2', 'an'), 'cùng tên từ IP khác không bị chặn');
});

test('chặn theo IP khi thử nhiều tên', () => {
  const l = limiter();
  for (let i = 0; i < 5; i += 1) assert.ok(!blocked(l, '1.1.1.1', `u${i}`));
  assert.ok(blocked(l, '1.1.1.1', 'u9'));
});

test('đăng nhập đúng không bị tính', () => {
  const l = limiter();
  for (let i = 0; i < 50; i += 1) {
    const a = l.attempt('1.1.1.1', `u${i % 2}`);
    assert.strictEqual(a.retryAfter, 0);
    a.success();
  }
});

test('hết cửa sổ thì mở lại; request bị chặn không kéo dài cửa sổ', () => {
  let t = 0;
  const l = limiter({ now: () => t });
  for (let i = 0; i < 3; i += 1) l.attempt('1.1.1.1', 'an');
  t = 900;
  assert.strictEqual(l.attempt('1.1.1.1', 'an').retryAfter, 1);
  t = 1001;
  assert.ok(!blocked(l, '1.1.1.1', 'an'));
});

test('số khóa trong bộ nhớ có giới hạn', () => {
  const l = limiter({ maxKeys: 4, perUser: 1 });
  l.attempt('1.1.1.1', 'an');
  for (let i = 0; i < 20; i += 1) l.attempt(`2.2.2.${i}`, 'x');
  assert.ok(!blocked(l, '1.1.1.1', 'an'), 'khóa cũ nhất đã bị bỏ');
});

test('IP thật: tin X-Real-IP từ proxy nội bộ, bỏ qua X-Forwarded-For', () => {
  const req = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });
  const spoof = { 'x-forwarded-for': '9.9.9.9' };
  assert.strictEqual(clientIp(req('172.18.0.5', { ...spoof, 'x-real-ip': '10.1.2.3' })), '10.1.2.3');
  assert.strictEqual(clientIp(req('::ffff:127.0.0.1', { 'x-real-ip': '10.1.2.3' })), '10.1.2.3');
  assert.strictEqual(clientIp(req('203.0.113.7', { 'x-real-ip': '10.1.2.3' })), '203.0.113.7');
  assert.strictEqual(clientIp(req('172.18.0.5', spoof)), '172.18.0.5');
  assert.strictEqual(clientIp(req('172.18.0.5', { 'x-real-ip': 'rác' })), '172.18.0.5');
});
