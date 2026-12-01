const { randomUUID } = require('crypto');
const { Router } = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { audit } = require('../audit');
const { config } = require('../config');
const { pool, tx } = require('../db');
const { h, HttpError } = require('../http');
const { authenticate } = require('./middleware');

const authRouter = Router();

const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

const loginSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

authRouter.post(
  '/login',
  h(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const r = await pool.query(
      `SELECT u.id, u.username, u.full_name, u.password_hash, u.active,
              COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles,
              COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = u.id), '{}') AS divisions
       FROM users u WHERE lower(u.username) = lower($1)`,
      [username],
    );
    const row = r.rows[0];
    const ok = await bcrypt.compare(password, row ? row.password_hash : DUMMY_HASH);
    if (!row || !row.active || !ok) {
      await audit(pool, row ? row.id : null, 'LOGIN_FAILED', 'user', username, null, null);
      throw new HttpError(401, 'BAD_CREDENTIALS', 'Sai tên đăng nhập hoặc mật khẩu.');
    }
    const jti = randomUUID();
    const token = jwt.sign({ sub: String(row.id), jti }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
    await audit(pool, row.id, 'LOGIN', 'user', row.id, null, null);
    res.json({
      token,
      user: { id: row.id, username: row.username, fullName: row.full_name, roles: row.roles, divisions: row.divisions },
    });
  }),
);

authRouter.post(
  '/logout',
  authenticate,
  h(async (req, res) => {
    const user = req.user;
    await tx(async (c) => {
      await c.query('DELETE FROM revoked_tokens WHERE expires_at < now()');
      await c.query('INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING', [
        user.jti,
        user.exp,
      ]);
      await audit(c, user.id, 'LOGOUT', 'user', user.id, null, null);
    });
    res.json({ ok: true });
  }),
);

authRouter.get(
  '/me',
  authenticate,
  h(async (req, res) => {
    const u = req.user;
    res.json({ id: u.id, username: u.username, fullName: u.fullName, roles: u.roles, divisions: u.divisions });
  }),
);

module.exports = { authRouter };
