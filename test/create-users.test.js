const test = require('node:test');
const assert = require('node:assert');
const { validateInput } = require('../src/create-users');

const user = (username, roles = ['REQUESTER']) => ({ username, roles });

test('danh sách tài khoản hợp lệ', () => {
  assert.equal(validateInput({ users: [user('a.one'), user('b.two')] }, 'Abcdefg1').users.length, 2);
});

test('từ chối mật khẩu yếu, trùng tên, vai trò hệ thống', () => {
  assert.throws(() => validateInput({ users: [user('a.one')] }, 'abcdefgh'), /USERS_PASSWORD/);
  assert.throws(() => validateInput({ users: [user('a.one'), user('A.One')] }, 'Abcdefg1'), /Duplicate/);
  assert.throws(() => validateInput({ users: [user('a.one', ['ADMIN'])] }, 'Abcdefg1'), /system roles/);
  assert.throws(() => validateInput({ users: [user('a.one', [])] }, 'Abcdefg1'), /roles/);
});
