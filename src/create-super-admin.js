// Tạo SUPER_ADMIN đầu tiên trên môi trường mới:
//   ADMIN_USERNAME=... ADMIN_PASSWORD=... node src/create-super-admin.js
const bcrypt = require('bcryptjs');
const { audit } = require('./modules/audit/log');
const { pool, tx } = require('./shared/db');

async function main() {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!/^[a-zA-Z0-9._-]{3,50}$/.test(username)) throw new Error('ADMIN_USERNAME: 3-50 characters, letters, digits, . _ -');
  if (password.length < 8 || password.length > 72 || !/\p{L}/u.test(password) || !/\d/.test(password)) {
    throw new Error('ADMIN_PASSWORD: 8-72 characters with letters and digits.');
  }
  const hash = await bcrypt.hash(password, 10);
  await tx(async (c) => {
    const dup = await c.query('SELECT 1 FROM users WHERE lower(username) = lower($1)', [username]);
    if (dup.rowCount) throw new Error(`User ${username} already exists. Nothing changed.`);
    const r = await c.query('INSERT INTO users (username, password_hash, full_name) VALUES ($1,$2,$3) RETURNING id', [
      username, hash, process.env.ADMIN_FULL_NAME || username,
    ]);
    await c.query("INSERT INTO user_roles (user_id, role_code) VALUES ($1,'SUPER_ADMIN')", [r.rows[0].id]);
    await audit(c, r.rows[0].id, 'USER_CREATE', 'user', r.rows[0].id, null, { username, systemRole: 'SUPER_ADMIN', by: 'script' });
  });
  console.log(`Created SUPER_ADMIN ${username}`);
}

main()
  .then(() => pool.end())
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
