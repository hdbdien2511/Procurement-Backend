// Trao đổi trên hồ sơ (mục 8): chuỗi một cấp, trạng thái Cần xử lý / Đã xử lý / Tham khảo, nhắc tên.
const { userProfile, usersWithPermission } = require('../identity/index');
const { HttpError } = require('../../shared/http');
const notify = require('./notify');
const repo = require('./repo');
const { TALK_STATUSES, relation } = require('./rules');

const { badState, forbidden, log } = repo;

// Người nhắc tên được: người đề xuất, người rà soát của các phiếu, điều phối.
async function mentionable(c, kase, parts) {
  const people = new Map();
  const add = (u) => { if (u?.id) people.set(u.id, { id: u.id, fullName: u.fullName }); };
  add(await userProfile(c, kase.requesterId));
  for (const p of parts) {
    if (p.assigneeId) add(await userProfile(c, p.assigneeId));
    (await notify.eligibleUsers(c, kase, p.part, p.roleCode)).forEach(add);
  }
  (await usersWithPermission(c, 'review.coordinate')).forEach(add);
  return [...people.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, 'vi'));
}

async function open(c, actor, caseId) {
  const kase = await repo.lockCase(c, caseId);
  const parts = await repo.partsOf(c, [caseId]);
  const rel = relation(actor, kase.requesterId, kase.docType, parts, kase.status);
  if (!rel.isRequester && !rel.reviewer && !rel.coordinator) throw forbidden();
  if (!TALK_STATUSES.includes(kase.status)) throw badState('Hồ sơ đã kết thúc.');
  return { kase, parts, rel };
}

async function findMessage(c, caseId, id) {
  const row = (await c.query(
    'SELECT id, parent_id AS "parentId", author_id AS "authorId", visibility, status FROM review_messages WHERE id = $1 AND case_id = $2',
    [id, caseId],
  )).rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy trao đổi.');
  return row;
}

async function post(c, actor, caseId, b) {
  const { kase, parts, rel } = await open(c, actor, caseId);
  let parent = null;
  if (b.parentId) {
    parent = await findMessage(c, caseId, b.parentId);
    if (parent.parentId) parent = await findMessage(c, caseId, parent.parentId);
    if (rel.isRequester && parent.visibility !== 'SHARED') throw forbidden();
  }
  // Trả lời theo quyền xem của chuỗi; người đề xuất luôn là nội dung chia sẻ.
  const visibility = parent ? parent.visibility : rel.isRequester ? 'SHARED' : b.visibility;
  const status = parent ? 'NOTE' : b.status || 'NOTE';
  const allowed = new Set((await mentionable(c, kase, parts)).map((u) => u.id));
  const mentions = [...new Set(b.mentions || [])].filter((id) => id !== actor.id);
  if (mentions.some((id) => !allowed.has(id) || (visibility === 'INTERNAL' && id === kase.requesterId))) {
    throw new HttpError(400, 'BAD_MENTION', 'Người được nhắc không xem được trao đổi này.');
  }
  await repo.addMessage(c, caseId, { authorId: actor.id, body: b.body, visibility, parentId: parent?.id, status, mentions });
  await log(c, actor.id, 'COMMENT', caseId);

  // Người được nhắc và người đã tham gia chuỗi.
  const to = new Set(mentions);
  if (parent) {
    const r = await c.query('SELECT DISTINCT author_id AS id FROM review_messages WHERE (id = $1 OR parent_id = $1) AND author_id IS NOT NULL', [parent.id]);
    for (const row of r.rows) to.add(row.id);
  } else if (visibility === 'SHARED' && !rel.isRequester) to.add(kase.requesterId);
  to.delete(actor.id);
  if (visibility === 'INTERNAL') to.delete(kase.requesterId);
  for (const id of to) {
    await notify.enqueue(c, {
      to: await userProfile(c, id), kase,
      subject: mentions.includes(id) ? 'Bạn được nhắc trong trao đổi' : 'Trao đổi mới trên hồ sơ',
      body: `${actor.fullName} viết trên hồ sơ ${kase.code}. Đăng nhập cổng để xem.`,
    });
  }
}

// Đóng, mở lại chuỗi: người mở chuỗi hoặc điều phối.
const canResolve = (actorId, rel, message) => !message.parentId && message.status !== 'NOTE'
  && (message.authorId === actorId || rel.coordinator);

async function setStatus(c, actor, caseId, messageId, status) {
  const { rel } = await open(c, actor, caseId);
  const message = await findMessage(c, caseId, messageId);
  if (!canResolve(actor.id, rel, message)) throw forbidden('Chỉ người mở chuỗi hoặc điều phối đóng, mở lại được.');
  await c.query(
    `UPDATE review_messages SET status = $2::text, resolved_by = CASE WHEN $2::text = 'RESOLVED' THEN $3::int END,
       resolved_at = CASE WHEN $2::text = 'RESOLVED' THEN now() END WHERE id = $1`,
    [messageId, status, actor.id],
  );
  await log(c, actor.id, status === 'RESOLVED' ? 'THREAD_RESOLVE' : 'THREAD_REOPEN', caseId, { messageId });
}

// Dòng tóm tắt khi nộp tệp, kèm đóng các chuỗi do chính người nộp mở.
async function summarize(c, actor, caseId, text, visibility, resolveIds = []) {
  await repo.addMessage(c, caseId, { authorId: actor.id, body: text, visibility, kind: 'SUMMARY' });
  for (const id of resolveIds) await setStatus(c, actor, caseId, id, 'RESOLVED');
}

module.exports = { canResolve, mentionable, post, setStatus, summarize };
