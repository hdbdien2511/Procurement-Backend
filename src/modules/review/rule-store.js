// Bảng review_rules.
const { pool } = require('../../shared/db');

const SELECT = `SELECT id, code, area, title, benefit, level, doc_types AS "docTypes", contract_kinds AS "contractKinds", check_type AS "checkType",
  keywords, threshold::float8 AS threshold, active FROM review_rules`;

const all = async (c = pool) => (await c.query(`${SELECT} ORDER BY code`)).rows;
const active = async () => (await pool.query(`${SELECT} WHERE active ORDER BY code`)).rows;
const lock = async (c, id) => (await c.query(`${SELECT} WHERE id = $1 FOR UPDATE`, [id])).rows[0];

const values = (b, userId) => [b.code, b.area, b.title, b.benefit, b.level, b.docTypes, b.checkType, b.keywords, b.threshold, b.active, userId, b.contractKinds];

const insert = async (c, b, userId) => (await c.query(
  `INSERT INTO review_rules (code, area, title, benefit, level, doc_types, check_type, keywords, threshold, active, updated_by, contract_kinds)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, values(b, userId),
)).rows[0].id;

const update = (c, id, b, userId) => c.query(
  `UPDATE review_rules SET code = $2, area = $3, title = $4, benefit = $5, level = $6, doc_types = $7, check_type = $8,
     keywords = $9, threshold = $10, active = $11, updated_by = $12, contract_kinds = $13, updated_at = now() WHERE id = $1`, [id, ...values(b, userId)],
);

const remove = (c, id) => c.query('DELETE FROM review_rules WHERE id = $1', [id]);

module.exports = { active, all, insert, lock, remove, update };
