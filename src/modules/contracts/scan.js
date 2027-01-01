// Đọc hợp đồng đã ký trên cổng, tự ghi nhận hợp đồng có điều khoản tự gia hạn. Mỗi hồ sơ đọc một lần.
const { audit } = require('../audit/index');
const { contractLines } = require('../review/index');
const { pool, tx } = require('../../shared/db');
const { detectRenewal } = require('./renewal');
const store = require('./store');

const SIGNED = ['DA_KY_DUYET', 'HOAN_TAT'];

async function flag(c, kase, found) {
  const number = kase.documentNo || kase.code;
  const existing = (await c.query(
    'SELECT id FROM contract_records WHERE case_id = $1 OR number = $2 ORDER BY (case_id = $1) DESC NULLS LAST LIMIT 1', [kase.id, number],
  )).rows[0];
  if (existing) {
    await c.query(
      `UPDATE contract_records SET auto_renew = true, renewal_clause = $2,
         notice_days = CASE WHEN notice_days = 0 THEN $3 ELSE notice_days END, updated_at = now() WHERE id = $1`,
      [existing.id, found.clause, found.noticeDays],
    );
    return existing.id;
  }
  return (await c.query(
    `INSERT INTO contract_records (case_id, number, title, supplier_name, division, amount, currency, signed_date,
       auto_renew, notice_days, renewal_clause)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10) RETURNING id`,
    [kase.id, number, kase.title, kase.supplierName || '-', kase.division, kase.signedAmount ?? kase.amount ?? 0,
      kase.currency || 'VND', kase.signedDate, found.noticeDays, found.clause],
  )).rows[0].id;
}

let running = false;

async function scanSigned() {
  if (running) return;
  running = true;
  try {
    const done = new Set((await pool.query('SELECT case_id FROM contract_scans')).rows.map((r) => r.case_id));
    for (const kase of (await store.cases()).filter((k) => SIGNED.includes(k.status) && !done.has(k.id))) {
      try {
        await tx(async (c) => {
          const lines = await contractLines(c, kase.id);
          const found = lines && detectRenewal(lines);
          if (found) {
            const id = await flag(c, kase, found);
            await audit(c, null, 'CONTRACT_AUTO_RENEW', 'contract_record', id, null, found);
          }
          const result = !lines ? 'UNREADABLE' : found ? 'AUTO_RENEW' : 'NONE';
          await c.query('INSERT INTO contract_scans (case_id, result) VALUES ($1,$2) ON CONFLICT (case_id) DO NOTHING', [kase.id, result]);
        });
      } catch (e) {
        console.error(`Contract scan failed for case ${kase.id}:`, e.message);
      }
    }
  } finally {
    running = false;
  }
}

module.exports = { scanSigned };
