// Ghi đề nghị đính chính, duyệt và áp dụng; báo cho người liên quan.
const { usersWithPermission } = require('../identity/index');
const { notifyInApp } = require('../review/index');
const { HttpError } = require('../../shared/http');
const { paymentProblem } = require('./checks');
const { FIELDS, changesOf, fromCase, fromRecord, holdBack } = require('./correction-rules');
const store = require('./store');

const APPROVE = 'review.confirm_contract';
const json = (v) => (v === null || v === undefined ? null : JSON.stringify(v));

const todayVN = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

// Lưu hợp đồng: phần bổ sung, sửa thường áp ngay; phần phải duyệt giữ giá trị cũ và chờ duyệt.
async function saveWithHistory(c, id, data, user) {
  const cases = await store.cases(c);
  let base = null;
  let sourceCase = null;
  if (id) {
    const record = (await store.records(c)).find((r) => r.id === id);
    if (!record) return null;
    sourceCase = cases.find((k) => k.id === record.caseId);
    base = fromRecord(record, sourceCase);
  } else if (data.caseId) {
    sourceCase = cases.find((k) => k.id === data.caseId);
    base = sourceCase ? fromCase(sourceCase) : null;
  }
  const changes = base ? changesOf(base, data) : [];
  const waiting = changes.filter((x) => x.approval);
  if (waiting.length && !data.correctionReason) {
    throw new HttpError(400, 'VALIDATION', `Nhập lý do đính chính: ${waiting.map((x) => FIELDS[x.field]).join(', ')}.`);
  }
  const kept = holdBack(data, changes);
  // Giá trị đang chờ duyệt chưa được tính: các đợt phải nằm trong cả giá trị đang hiệu lực lẫn giá trị đề nghị.
  const previous = id ? { amount: base.amount, milestones: (await store.milestones(c)).filter((m) => m.recordId === id) } : null;
  const error = paymentProblem({ milestones: data.milestones, amount: Math.min(data.amount, kept.amount) }, todayVN(), previous);
  if (error) throw new HttpError(400, 'VALIDATION', error);
  const saved = await store.save(c, id, kept, user.id);
  if (!saved) return null;
  for (const x of changes) {
    if (x.approval) {
      await c.query(
        `UPDATE contract_corrections SET status = 'REJECTED', decided_by = $3, decided_at = now(), decision_note = 'Thay bằng đề nghị mới'
         WHERE record_id = $1 AND field = $2 AND status = 'PENDING'`, [saved, x.field, user.id],
      );
    }
    await c.query(
      'INSERT INTO contract_corrections (record_id, field, old_value, new_value, reason, status, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [saved, x.field, json(x.old), json(x.next), data.correctionReason || null, x.approval ? 'PENDING' : 'APPLIED', user.id],
    );
  }
  if (waiting.length) {
    for (const u of await usersWithPermission(c, APPROVE)) {
      if (u.id !== user.id) {
        await notifyInApp(c, u.id, { title: `Đính chính hợp đồng ${data.number} chờ duyệt`, body: waiting.map((x) => FIELDS[x.field]).join(', '), link: '/contracts' });
      }
    }
  }
  return { id: saved, pending: waiting.length };
}

async function decide(c, user, correctionId, decision, note) {
  const x = (await c.query(
    `SELECT record_id AS "recordId", field, old_value AS old, new_value AS next, status, requested_by AS "requestedBy"
     FROM contract_corrections WHERE id = $1 FOR UPDATE`, [correctionId],
  )).rows[0];
  if (!x) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy đề nghị đính chính.');
  if (x.status !== 'PENDING') throw new HttpError(409, 'INVALID_STATE', 'Đề nghị này đã được xử lý.');
  if (x.requestedBy === user.id) throw new HttpError(403, 'SELF_APPROVAL', 'Người đề nghị không được tự duyệt.');
  const record = (await store.records(c)).find((r) => r.id === x.recordId);
  const kase = (await store.cases(c)).find((k) => k.id === record.caseId);
  if (decision === 'APPROVE') {
    const current = fromRecord(record, kase);
    // Giá trị đã đổi sau khi đề nghị thì không áp đè.
    if (changesOf({ [x.field]: x.old, ...(x.field === 'amount' ? x.old : {}) }, current).some((d) => d.field === x.field)) {
      throw new HttpError(409, 'STALE', 'Giá trị đã thay đổi từ lúc đề nghị. Hãy từ chối và đề nghị lại.');
    }
    if (x.field === 'amount') {
      const milestones = (await store.milestones(c)).filter((m) => m.recordId === x.recordId);
      const error = paymentProblem({ milestones, amount: x.next.amount }, todayVN(), { amount: record.amount, milestones });
      if (error) throw new HttpError(409, 'VALIDATION', error);
    }
    await store.applyValue(c, x.recordId, x.field, x.next, user.id);
  }
  await c.query(
    'UPDATE contract_corrections SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1',
    [correctionId, decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', user.id, note || null],
  );
  const title = `Đính chính ${FIELDS[x.field]} của hợp đồng ${record.number}: ${decision === 'APPROVE' ? 'đã duyệt' : 'bị từ chối'}`;
  // Người đề nghị và người lập hồ sơ ở bước trước.
  const link = kase ? `/review/cases/${kase.sourceCaseId || kase.id}` : '/contracts';
  for (const id of new Set([x.requestedBy, kase?.requesterId].filter((u) => u && u !== user.id))) {
    await notifyInApp(c, id, { title, body: note || '', link });
  }
  return { recordId: x.recordId, field: x.field };
}

module.exports = { APPROVE, decide, saveWithHistory };
