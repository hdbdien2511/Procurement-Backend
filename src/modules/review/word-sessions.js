// Phiên sửa tệp bằng Word. Liên kết chỉ lưu dạng băm; quyền kiểm lại ở mỗi yêu cầu.
const { createHash, randomBytes, randomUUID } = require('crypto');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { getObject, putObject } = require('../../shared/storage');
const { userAccess } = require('../identity/index');
const repo = require('./repo');
const { canEditInWord, fileSet, relation } = require('./rules');
const uploads = require('./uploads');

const HOURS = 8;
const LOCK_SECONDS = 3600;

const hashOf = (token) => createHash('sha256').update(token).digest('hex');

const gone = () => new HttpError(404, 'NOT_FOUND', 'Liên kết đã hết hạn hoặc tệp không còn.');

// Hồ sơ, tệp gốc và quyền của người này với tệp.
async function context(c, user, kase, fileId) {
  const files = await repo.filesOf(c, kase.id);
  const source = files.find((f) => f.id === fileId);
  if (!source) throw gone();
  const rel = relation(user, kase.requesterId, kase.docType, await repo.partsOf(c, [kase.id]), kase.status);
  if (!rel.reviewer) throw repo.forbidden();
  return { files, source, writable: canEditInWord(rel, kase, source) };
}

// Người khác đang giữ khóa trên cùng tệp gốc.
async function otherLock(c, session) {
  const r = await c.query(
    `SELECT u.full_name AS name FROM review_edit_sessions s JOIN public_users u ON u.id = s.user_id
     WHERE s.file_id = $1 AND s.user_id <> $2 AND s.lock_until > now() AND s.expires_at > now() LIMIT 1`,
    [session.file_id, session.user_id],
  );
  return r.rows[0]?.name || null;
}

async function createLink(user, fileId) {
  const found = (await pool.query('SELECT case_id FROM review_files WHERE id = $1 AND deleted_at IS NULL', [fileId])).rows[0];
  if (!found) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
  const kase = await repo.getCase(pool, found.case_id);
  const { source, writable } = await context(pool, user, kase, fileId);
  if (!writable) throw repo.badState('Chỉ sửa bằng Word được tệp .docx, .xlsx của hồ sơ đang rà soát.');
  const token = randomBytes(32).toString('base64url');
  await pool.query('DELETE FROM review_edit_sessions WHERE expires_at < now()');
  await pool.query(
    `INSERT INTO review_edit_sessions (token_hash, file_id, case_id, user_id, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))`,
    [hashOf(token), fileId, kase.id, user.id, HOURS],
  );
  await repo.log(pool, user.id, 'WORD_LINK', kase.id, { fileId });
  return {
    path: `/api/dav/${token}/${encodeURIComponent(source.name)}`,
    lockedBy: await otherLock(pool, { file_id: fileId, user_id: user.id }),
  };
}

// Phiên còn hạn kèm người dùng còn hoạt động, và bản hiện hành của tệp (đã lưu hoặc gốc).
async function open(token) {
  const session = (await pool.query(
    'SELECT * FROM review_edit_sessions WHERE token_hash = $1 AND expires_at > now()', [hashOf(token)],
  )).rows[0];
  if (!session) throw gone();
  const user = await userAccess(pool, session.user_id);
  if (!user?.active) throw gone();
  const kase = await repo.getCase(pool, session.case_id);
  const { files, source, writable } = await context(pool, user, kase, session.file_id);
  return { session, user, kase, source, writable, current: files.find((f) => f.id === session.saved_file_id) || source };
}

const read = (file) => getObject(file.objectKey);

// Trả về mã khóa, hoặc ném 423 khi người khác đang sửa.
async function lock(state, refresh) {
  if (!state.writable) throw repo.forbidden('Tệp chỉ đọc.');
  return tx(async (c) => {
    await repo.lockCase(c, state.kase.id);
    const holder = await otherLock(c, state.session);
    if (holder) throw new HttpError(423, 'LOCKED', `${holder} đang sửa tệp này.`);
    const token = refresh && state.session.lock_token ? state.session.lock_token : `opaquelocktoken:${randomUUID()}`;
    await c.query(
      'UPDATE review_edit_sessions SET lock_token = $2, lock_until = now() + make_interval(secs => $3) WHERE token_hash = $1',
      [state.session.token_hash, token, LOCK_SECONDS],
    );
    return { token, seconds: LOCK_SECONDS };
  });
}

async function unlock(state, token) {
  await pool.query(
    'UPDATE review_edit_sessions SET lock_token = NULL, lock_until = NULL WHERE token_hash = $1 AND lock_token = $2',
    [state.session.token_hash, token],
  );
}

// Lưu từ Word: không đè tệp gốc. Lần đầu tạo bản góp ý nội bộ, các lần sau cập nhật bản đó,
// trừ khi bản đó đã được dùng trong một kết luận.
async function save(state, data) {
  const [file] = await uploads.inspect([{ name: state.source.name, data }]);
  return tx(async (c) => {
    const kase = await repo.lockCase(c, state.kase.id);
    const session = (await c.query('SELECT * FROM review_edit_sessions WHERE token_hash = $1', [state.session.token_hash])).rows[0];
    if (!session) throw gone();
    const { files, source, writable } = await context(c, state.user, kase, session.file_id);
    if (!writable) throw repo.badState('Hồ sơ không còn ở bước rà soát.');
    const holder = await otherLock(c, session);
    if (holder) throw new HttpError(423, 'LOCKED', `${holder} đang sửa tệp này.`);
    const saved = files.find((f) => f.id === session.saved_file_id);
    if (file.sha256 === (saved || source).sha256) return file;
    const used = saved && (await repo.decisionRefs(c, kase.id)).some((d) => d.fileIds.includes(saved.id));
    let id = saved?.id;
    if (saved && !used) {
      const objectKey = randomUUID();
      await putObject(objectKey, file.data, file.mime);
      await c.query(
        'UPDATE review_files SET sha256 = $2, size = $3, object_key = $4, scan_status = $5, created_at = now() WHERE id = $1',
        [saved.id, file.sha256, file.size, objectKey, file.scanStatus],
      );
    } else {
      const basedOnRound = fileSet(files, kase.round).some((f) => f.id === source.id) ? kase.round : source.round;
      await uploads.saveReviewerFiles(c, kase, [file], { basedOnRound, uploadedBy: state.user.id, channel: 'PORTAL' });
      id = (await c.query('SELECT max(id) AS id FROM review_files WHERE case_id = $1', [kase.id])).rows[0].id;
      await c.query('UPDATE review_edit_sessions SET saved_file_id = $2 WHERE token_hash = $1', [session.token_hash, id]);
    }
    await repo.log(c, state.user.id, 'FILE_UPLOAD', kase.id, { via: 'WORD', sourceFileId: source.id, fileId: id, sha256: file.sha256 });
    return file;
  });
}

module.exports = { createLink, lock, open, read, save, unlock };
