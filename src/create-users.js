// Tạo nhiều tài khoản nghiệp vụ, danh sách JSON đọc từ stdin, mật khẩu chung từ biến môi trường:
//   USERS_PASSWORD=... node src/create-users.js < users.json
// Tài khoản đã có thì giữ nguyên, không đổi mật khẩu hay vai trò.
const { isSystemRole } = require('./modules/identity/permissions');

function validateInput(data, password) {
  if (password.length < 8 || password.length > 72 || !/\p{L}/u.test(password) || !/\d/.test(password)) {
    throw new Error('USERS_PASSWORD: 8-72 characters with letters and digits.');
  }
  const divisions = data?.divisions || [];
  const users = data?.users;
  if (!Array.isArray(users) || !users.length) throw new Error('"users" must be a non-empty array.');
  const seen = new Set();
  for (const u of users) {
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(u.username || '')) throw new Error(`Invalid username: ${u.username}`);
    const key = u.username.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate username: ${u.username}`);
    seen.add(key);
    if (!Array.isArray(u.roles) || !u.roles.length) throw new Error(`${u.username}: "roles" is required.`);
    if (u.roles.some(isSystemRole)) throw new Error(`${u.username}: system roles cannot be assigned here.`);
  }
  return { divisions, users };
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk;
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

async function main() {
  const bcrypt = require('bcryptjs');
  const { audit } = require('./modules/audit/log');
  const { tx } = require('./shared/db');
  const password = process.env.USERS_PASSWORD || '';
  const { divisions, users } = validateInput(await readStdin(), password);

  await tx(async (c) => {
    for (const d of divisions) {
      if (d.group) await c.query('INSERT INTO division_groups (name) VALUES ($1) ON CONFLICT DO NOTHING', [d.group]);
      await c.query(
        `INSERT INTO divisions (code, name, group_name) VALUES ($1,$2,$3)
         ON CONFLICT (code) DO UPDATE SET group_name = COALESCE(EXCLUDED.group_name, divisions.group_name)`,
        [d.code, d.name, d.group || null],
      );
    }
    for (const u of users) {
      const dup = await c.query('SELECT 1 FROM users WHERE lower(username) = lower($1)', [u.username]);
      if (dup.rowCount) {
        console.log(`Skipped ${u.username}: already exists.`);
        continue;
      }
      const known = await c.query('SELECT code FROM roles WHERE active AND code = ANY($1)', [u.roles]);
      if (known.rowCount !== new Set(u.roles).size) throw new Error(`${u.username}: unknown or inactive role.`);
      const r = await c.query('INSERT INTO users (username, password_hash, full_name) VALUES ($1,$2,$3) RETURNING id', [
        u.username, await bcrypt.hash(password, 10), u.fullName || u.username,
      ]);
      const id = r.rows[0].id;
      const department = u.department || u.divisions?.[0] || null;
      if (department) await c.query('UPDATE users SET department = $2 WHERE id = $1', [id, department]);
      for (const role of new Set(u.roles)) {
        await c.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [id, role]);
      }
      for (const d of new Set(u.divisions || [])) {
        await c.query('INSERT INTO user_scopes (user_id, division) VALUES ($1,$2)', [id, d]);
      }
      await audit(c, id, 'USER_CREATE', 'user', id, null, {
        username: u.username, roles: u.roles, divisions: u.divisions || [], by: 'script',
      });
      console.log(`Created ${u.username}: ${u.roles.join(', ')}`);
    }
  });
}

if (require.main === module) {
  const { pool } = require('./shared/db');
  main()
    .then(() => pool.end())
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}

module.exports = { validateInput };
