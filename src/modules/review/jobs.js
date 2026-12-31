// Việc nền: gửi lại thư, nhắc bổ sung, tự hủy, cảnh báo SLA.
const { pool, tx } = require('../../shared/db');
const cases = require('./cases');
const { createMailer } = require('./mail-adapter');
const { shortError } = require('./mail-config');
const { loadForUse } = require('./mail-store');
const notify = require('./notify');
const { flushOutbox } = require('./outbox');
const repo = require('./repo');
const { OPEN_PARTS, PART_LABELS } = require('./rules');
const { businessDaysBetween, businessHoursBetween } = require('./sla');

const DAY = 86400000;
const REMIND_AFTER_WORKDAYS = 5;
const CANCEL_AFTER_DAYS = 30;
const WARN_BEFORE_DAYS = 5;

const followUp = (id, now) => tx(async (c) => {
  const kase = await repo.lockCase(c, id);
  if (kase.status !== 'CHO_BO_SUNG' || !kase.waitingSince) return;
  const waited = now - kase.waitingSince;
  if (waited >= CANCEL_AFTER_DAYS * DAY && kase.cancelWarnedAt && now - kase.cancelWarnedAt >= WARN_BEFORE_DAYS * DAY) {
    await cases.cancel(c, kase, null, `Không bổ sung trong ${CANCEL_AFTER_DAYS} ngày.`);
  } else if (waited >= (CANCEL_AFTER_DAYS - WARN_BEFORE_DAYS) * DAY && !kase.cancelWarnedAt) {
    await notify.toRequester(c, kase, 'Hồ sơ sắp bị hủy',
      `Hồ sơ ${kase.code} sẽ tự hủy sau ${WARN_BEFORE_DAYS} ngày nếu không bổ sung.`);
    await c.query('UPDATE review_cases SET cancel_warned_at = $2 WHERE id = $1', [id, now]);
  } else if (!kase.remindedAt && businessDaysBetween(kase.waitingSince, now, repo.holidays()) >= REMIND_AFTER_WORKDAYS) {
    await notify.toRequester(c, kase, 'Nhắc bổ sung hồ sơ', `Hồ sơ ${kase.code} đang chờ bạn bổ sung.`);
    await c.query('UPDATE review_cases SET reminded_at = $2 WHERE id = $1', [id, now]);
  }
});

const slaCheck = (caseId, now) => tx(async (c) => {
  const kase = await repo.lockCase(c, caseId);
  if (!['MOI_NHAN', 'DANG_REVIEW'].includes(kase.status)) return;
  for (const p of await repo.partsOf(c, [caseId])) {
    if (!OPEN_PARTS.includes(p.status)) continue;
    const late = now >= p.dueAt;
    const skip = late ? p.overdueAt : p.warnedAt || businessHoursBetween(now, p.dueAt, repo.holidays()) > 2;
    if (skip) continue;
    const subject = late ? 'Phiếu rà soát quá hạn' : 'Phiếu rà soát sắp quá hạn';
    const body = `Hồ sơ ${kase.code}, phiếu ${PART_LABELS[p.part]}, hạn ${cases.formatTime(p.dueAt)}.`;
    await notify.toReviewers(c, kase, [p], subject, body);
    for (const u of await notify.coordinators(c, kase)) await notify.enqueue(c, { to: u, kase, subject, body });
    await c.query(
      late ? 'UPDATE review_parts SET overdue_at = $2 WHERE id = $1' : 'UPDATE review_parts SET warned_at = $2 WHERE id = $1',
      [p.id, now],
    );
  }
});

// Một hồ sơ lỗi không làm dừng các hồ sơ khác.
async function each(ids, fn) {
  for (const id of ids) await fn(id).catch((e) => console.error('Review job failed for case', id, e));
}

// Kênh gửi theo cấu hình đã lưu, cho hàng đợi thư của module khác (server.js nối).
async function currentMailer() {
  const { settings } = await loadForUse();
  return createMailer(settings.mode, settings);
}

// Cấu hình thư sai không làm hỏng việc nền; thư vẫn nằm trong hàng đợi.
async function sendQueued() {
  try {
    const { settings } = await loadForUse();
    await flushOutbox(createMailer(settings.mode, settings));
  } catch (e) {
    console.error('Mail send failed:', shortError(e));
  }
}

let running = false;

async function runJobs(now = new Date()) {
  if (running) return;
  running = true;
  try {
    const waiting = await pool.query(`SELECT id FROM review_cases WHERE status = 'CHO_BO_SUNG'`);
    await each(waiting.rows.map((r) => r.id), (id) => followUp(id, now));
    // Lọc thô 14 ngày tới (đủ cho kỳ nghỉ dài), giờ làm việc được tính lại cho từng phiếu.
    const due = await pool.query(
      `SELECT DISTINCT p.case_id FROM review_parts p JOIN review_cases k ON k.id = p.case_id
       WHERE k.status IN ('MOI_NHAN','DANG_REVIEW') AND p.status IN ('CHO_NHAN','DANG_XEM')
         AND p.overdue_at IS NULL AND p.due_at <= $1`,
      [new Date(now.getTime() + 14 * DAY)],
    );
    await each(due.rows.map((r) => r.case_id), (id) => slaCheck(id, now));
    await sendQueued();
  } finally {
    running = false;
  }
}

module.exports = { currentMailer, runJobs };
