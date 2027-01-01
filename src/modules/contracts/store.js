const { pool } = require('../../shared/db');

const RECORD = `SELECT id, case_id AS "caseId", number, title, parent_id AS "parentId", supplier_name AS "supplierName", division,
  owner_name AS "ownerName", amount::float8 AS amount, currency, signed_date::text AS "signedDate", start_date::text AS "startDate",
  end_date::text AS "endDate", auto_renew AS "autoRenew", notice_days AS "noticeDays", guarantee_amount::float8 AS "guaranteeAmount",
  guarantee_expiry::text AS "guaranteeExpiry", warranty_end::text AS "warrantyEnd", state, note, renewal_clause AS "renewalClause",
  signer_hsc AS "signerHsc", signer_partner AS "signerPartner", party_type AS "partyType", form, content, l8_codes AS "l8Codes",
  l10_codes AS "l10Codes", reviewed_outside AS "reviewedOutside" FROM contract_records`;

const records = async (c = pool) => (await c.query(`${RECORD} ORDER BY id DESC`)).rows;

const milestones = async (c = pool) => (await c.query(
  `SELECT id, record_id AS "recordId", kind, title, due_date::text AS "dueDate", amount::float8 AS amount,
     accepted_on::text AS "acceptedOn", paid_on::text AS "paidOn", paid_amount::float8 AS "paidAmount"
   FROM contract_milestones ORDER BY due_date, id`,
)).rows;

const annualReviews = async (c = pool) => (await c.query(
  `SELECT a.record_id AS "recordId", a.cycle::text AS cycle, a.side, a.decision, a.note, u.full_name AS "reviewerName",
     (a.reviewed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "reviewedDate"
   FROM contract_annual_reviews a LEFT JOIN public_users u ON u.id = a.reviewed_by`,
)).rows;

const corrections = async (c = pool) => (await c.query(
  `SELECT x.id, x.record_id AS "recordId", x.field, x.old_value AS old, x.new_value AS next, x.reason, x.status,
     x.requested_by AS "requestedBy", a.full_name AS "requestedName", b.full_name AS "decidedName", x.decision_note AS "decisionNote",
     (x.requested_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "requestedDate"
   FROM contract_corrections x LEFT JOIN public_users a ON a.id = x.requested_by LEFT JOIN public_users b ON b.id = x.decided_by
   ORDER BY x.id DESC LIMIT 2000`,
)).rows;

// Áp một giá trị đã được duyệt.
async function applyValue(c, recordId, field, value, userId) {
  const set = field === 'amount' ? { amount: value.amount, currency: value.currency } : { [field]: value };
  const keys = Object.keys(set).filter((k) => FIELDS.includes(k));
  await c.query(
    `UPDATE contract_records SET ${keys.map((k, i) => `${columnOf(k)} = $${i + 3}`).join(', ')}, updated_by = $2, updated_at = now() WHERE id = $1`,
    [recordId, userId, ...keys.map((k) => set[k])],
  );
}

// Hồ sơ đã ký mà app không đọc được văn bản.
const unreadableCases = async (c = pool) => (await c.query("SELECT case_id FROM contract_scans WHERE result = 'UNREADABLE'")).rows.map((r) => r.case_id);

const saveAnnualReview = (c, recordId, cycle, side, decision, note, userId) => c.query(
  `INSERT INTO contract_annual_reviews (record_id, cycle, side, decision, note, reviewed_by) VALUES ($1,$2,$3,$4,$5,$6)
   ON CONFLICT (record_id, cycle, side) DO UPDATE SET decision = $4, note = $5, reviewed_by = $6, reviewed_at = now()`,
  [recordId, cycle, side, decision, note, userId],
);

// Hợp đồng, phụ lục trên cổng rà soát (view của module review).
const cases = async (c = pool) => (await c.query(
  `SELECT v.id, v.code, v.title, v.doc_type AS "docType", v.status, v.division, v.supplier_name AS "supplierName",
     v.amount::float8 AS amount, v.currency, v.signed_amount::float8 AS "signedAmount", v.signed_date::text AS "signedDate",
     v.document_no AS "documentNo", v.signer, v.budget_code AS "budgetCode", v.requester_id AS "requesterId", v.round, v.source_case_id AS "sourceCaseId", v.overdue,
     (v.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "createdDate",
     (v.confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "confirmedDate",
     (v.updated_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "updatedDate"
   FROM public_review_contracts v ORDER BY v.id DESC`,
)).rows;

const FIELDS = ['caseId', 'number', 'title', 'parentId', 'supplierName', 'division', 'ownerName', 'amount', 'currency', 'signedDate',
  'startDate', 'endDate', 'autoRenew', 'noticeDays', 'guaranteeAmount', 'guaranteeExpiry', 'warrantyEnd', 'state', 'note', 'signerHsc', 'signerPartner', 'partyType', 'form', 'content', 'l8Codes',
  'l10Codes', 'reviewedOutside'];
const columnOf = (k) => k.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);

async function save(c, id, data, userId) {
  const cols = [...FIELDS.map(columnOf), 'updated_by'];
  const empty = { l8Codes: [], l10Codes: [], reviewedOutside: false };
  const values = [...FIELDS.map((k) => data[k] ?? empty[k] ?? null), userId];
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

module.exports = { annualReviews, applyValue, cases, corrections, milestones, records, save, saveAnnualReview, unreadableCases };
