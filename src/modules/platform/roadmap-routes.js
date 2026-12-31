// Tab Roadmap của quản trị hệ thống: đọc roadmap.md do quản trị tải lên, hoặc tệp trên máy chủ
// (ROADMAP_FILE, chỉ đọc); bản nào mới hơn thì dùng. App không sửa nội dung; nút "Đã làm" chỉ ghi lời báo vào DB, trạng thái việc vẫn do tệp quyết định.
const fs = require('fs/promises');
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission } = require('../identity/index');
const { pool } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { parseRoadmap } = require('./roadmap');

async function serverFile() {
  const file = process.env.ROADMAP_FILE;
  if (!file) return null;
  try {
    const [text, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
    return { content: text, updatedAt: stat.mtime };
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function load() {
  const [file, upload] = await Promise.all([
    serverFile(),
    pool.query('SELECT content, uploaded_at AS "updatedAt" FROM roadmap_file').then((r) => r.rows[0]),
  ]);
  const newest = [file, upload].filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return newest ? { ...parseRoadmap(newest.content), updatedAt: newest.updatedAt } : null;
}

const roadmapRouter = Router();
roadmapRouter.use(authenticate, requirePermission('system.monitor'));

roadmapRouter.get(
  '/',
  h(async (_req, res) => {
    const data = await load();
    if (!data) return res.json({ configured: false, tasks: [] });
    const { rows } = await pool.query(
      `SELECT m.code, m.ask, m.done_at AS "doneAt", u.full_name AS "doneBy"
         FROM roadmap_marks m JOIN public_users u ON u.id = m.done_by`,
    );
    const marks = new Map(rows.map((m) => [m.code, m]));
    // Agent đổi nội dung cần làm thì lời báo cũ không còn hiệu lực.
    const tasks = data.tasks.map((t) => {
      const m = marks.get(t.code);
      return { ...t, mark: m && m.ask === t.need ? { doneAt: m.doneAt, doneBy: m.doneBy } : null };
    });
    res.json({ configured: true, found: data.found, updatedAt: data.updatedAt, tasks });
  }),
);

// Giới hạn ký tự giữ body dưới mức 1 MB của parser chung.
const upload = z.object({ content: z.string().min(1).max(300000) });

roadmapRouter.post(
  '/file',
  h(async (req, res) => {
    const { content } = upload.parse(req.body);
    const { found, tasks } = parseRoadmap(content);
    if (!found) throw new HttpError(400, 'NO_TABLE', 'Tệp không có bảng việc. Chọn đúng tệp roadmap.md có mục "Bảng việc theo dõi".');
    await pool.query(
      `INSERT INTO roadmap_file (id, content, uploaded_by) VALUES (1,$1,$2)
       ON CONFLICT (id) DO UPDATE SET content = $1, uploaded_by = $2, uploaded_at = now()`,
      [content, req.user.id],
    );
    await audit(pool, req.user.id, 'ROADMAP_UPLOADED', 'roadmap', null, null, { tasks: tasks.length });
    res.status(204).end();
  }),
);

const body = z.object({ code: z.string().min(1).max(40), done: z.boolean() });

roadmapRouter.post(
  '/marks',
  h(async (req, res) => {
    const { code, done } = body.parse(req.body);
    const task = (await load())?.tasks.find((t) => t.code === code);
    if (!task?.need) throw new HttpError(404, 'NO_TASK', 'Việc này không còn trong danh sách cần bạn làm. Tải lại trang.');
    if (done) {
      await pool.query(
        `INSERT INTO roadmap_marks (code, ask, done_by) VALUES ($1,$2,$3)
         ON CONFLICT (code) DO UPDATE SET ask = $2, done_by = $3, done_at = now()`,
        [code, task.need, req.user.id],
      );
    } else {
      await pool.query('DELETE FROM roadmap_marks WHERE code = $1', [code]);
    }
    await audit(pool, req.user.id, done ? 'ROADMAP_MARKED' : 'ROADMAP_UNMARKED', 'roadmap', null, null, { code, need: task.need });
    res.status(204).end();
  }),
);

module.exports = { roadmapRouter };
