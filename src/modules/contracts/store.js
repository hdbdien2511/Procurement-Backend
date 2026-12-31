const { pool } = require('../../shared/db');

const RECORD = `SELECT id, case_id AS "caseId", number, title, parent_id AS "parentId", supplier_name AS "supplierName", division,
  owner_name AS "ownerName", amount::float8 AS amount, currency, signed_date::text AS "signedDate", start_date::text AS "startDate",
  end_date::text AS "endDate", auto_renew AS "autoRenew", notice_days AS "noticeDays", guarantee_amount::float8 AS "guaranteeAmount",
  guarantee_expiry::text AS "guaranteeExpiry", warranty_end::text AS "warrantyEnd", state, note FROM contract_records`;

const records = async (c = pool) => (await c.query(`${RECORD} ORDER BY id DESC`)).rows;

const milestones = async (c = pool) => (await c.query(
  `SELECT id, record_id AS "recordId", kind, title, due_date::text AS "dueDate", amount::float8 AS amount,
     accepted_on::text AS "acceptedOn", paid_on::text AS "paidOn", paid_amount::float8 AS "paidAmount"
   FROM contract_milestones ORDER BY due_date, id`,
)).rows;

// Hợp đồng, phụ lục trên cổng rà soát (view của module review).
const cases = async (c = pool) => (await c.query(
  `SELECT v.id, v.code, v.title, v.doc_type AS "docType", v.status, v.division, v.supplier_name AS "supplierName",
     v.amount::float8 AS amount, v.currency, v.signed_amount::float8 AS "signedAmount", v.signed_date::text AS "signedDate",
     v.document_no AS "documentNo", v.round, v.source_case_id AS "sourceCaseId", v.overdue,
     (v.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "createdDate",
     (v.confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "confirmedDate",
     (v.updated_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "updatedDate"
   FROM public_review_contracts v ORDER BY v.id DESC`,
)).rows;

const FIELDS = ['caseId', 'number', 'title', 'parentId', 'supplierName', 'division', 'ownerName', 'amount', 'currency', 'signedDate',
  'startDate', 'endDate', 'autoRenew', 'noticeDays', 'guaranteeAmount', 'guaranteeExpiry', 'warrantyEnd', 'state', 'note'];
const columnOf = (k) => k.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);

async function save(c, id, data, userId) {
  const cols = [...FIELDS.map(columnOf), 'updated_by'];
  const values = [...FIELDS.map((k) => data[k] ?? null), userId];
  if (id) {
    const set = cols.map((col, i) => `${col} = $${i + 2}`).join(', ');
    const done = await c.query(`UPDATE contract_records SET ${set}, updated_at = now() WHERE id = $1`, [id, ...values]);
    if (!done.rowCount) return null;
  } else {
    id = (await c.query(
      `INSERT INTO contract_records (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, values,
    )).rows[0].id;
  }
  await c.query('DELETE FROM contract_milestones WHERE record_id = $1', [id]);
  for (const m of data.milestones) {
    await c.query(
      `INSERT INTO contract_milestones (record_id, kind, title, due_date, amount, accepted_on, paid_on, paid_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, m.kind, m.title, m.dueDate, m.amount, m.acceptedOn || null, m.paidOn || null, m.paidOn ? m.paidAmount : null],
    );
  }
  return id;
}

module.exports = { cases, milestones, records, save };
