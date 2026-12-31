// Bảng review_outcomes, review_rule_dismissed và số liệu rà soát của hợp đồng đã ký.
const { pool } = require('../../shared/db');

const SIGNED = `k.status IN ('DA_KY_DUYET','HOAN_TAT') AND k.doc_type IN ('HOP_DONG','PHU_LUC')`;

const missing = async (limit) => (await pool.query(
  `SELECT k.id, k.doc_type AS "docType", k.contract_kind AS "contractKind" FROM review_cases k
   WHERE ${SIGNED} AND NOT EXISTS (SELECT 1 FROM review_outcomes o WHERE o.case_id = k.id) ORDER BY k.id LIMIT $1`, [limit],
)).rows;

const countMissing = async () => (await pool.query(
  `SELECT count(*)::int AS n FROM review_cases k WHERE ${SIGNED} AND NOT EXISTS (SELECT 1 FROM review_outcomes o WHERE o.case_id = k.id)`,
)).rows[0].n;

const save = (caseId, data) => pool.query(
  'INSERT INTO review_outcomes (case_id, data) VALUES ($1,$2) ON CONFLICT (case_id) DO NOTHING', [caseId, JSON.stringify(data)],
);

const signed = async () => (await pool.query(
  `SELECT k.id AS "caseId", k.code, k.title, k.division, k.contract_kind AS "contractKind", k.round AS rounds,
     k.amount::float8 AS amount, k.signed_amount::float8 AS "signedAmount", k.currency,
     COALESCE(k.confirmed_at, k.updated_at) AS "signedAt", o.data, n.data AS negotiation
   FROM review_cases k JOIN review_outcomes o ON o.case_id = k.id
   LEFT JOIN review_negotiations n ON n.case_id = k.id WHERE ${SIGNED} ORDER BY "signedAt" DESC`,
)).rows;

const byPart = async () => (await pool.query(
  `SELECT d.part, count(DISTINCT d.case_id)::int AS contracts,
     count(*) FILTER (WHERE d.result = 'BO_SUNG')::int AS "supplements"
   FROM review_decisions d JOIN review_cases k ON k.id = d.case_id WHERE ${SIGNED} GROUP BY d.part ORDER BY d.part`,
)).rows;

const dismissed = async () => (await pool.query('SELECT key FROM review_rule_dismissed')).rows.map((r) => r.key);

const dismiss = (c, key, userId) => c.query(
  'INSERT INTO review_rule_dismissed (key, dismissed_by) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING', [key, userId],
);

const negotiationOf = async (caseId) => (await pool.query('SELECT data FROM review_negotiations WHERE case_id = $1', [caseId])).rows[0]?.data || null;

const saveNegotiation = (c, caseId, data, userId) => c.query(
  `INSERT INTO review_negotiations (case_id, data, updated_by) VALUES ($1,$2,$3)
   ON CONFLICT (case_id) DO UPDATE SET data = $2, updated_by = $3, updated_at = now()`, [caseId, JSON.stringify(data), userId],
);

module.exports = { negotiationOf, saveNegotiation, byPart, countMissing, dismiss, dismissed, missing, save, signed };
