// Mẫu thư, báo cáo, hàng đợi thư.
const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { audit } = require('../audit/index');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { REVIEWERS, idOf, wrap } = require('./http');
const { processInbound } = require('./inbound');
const { load } = require('./mail-store');
const queries = require('./queries');

const coordinate = requirePermission('review.coordinate');

function registerAdminRoutes(router) {
  router.get('/templates', requirePermission(...REVIEWERS, 'review.coordinate', 'review.audit'), wrap(async (_req, res) => {
    const r = await pool.query('SELECT id, doc_type AS "docType", result, subject, body, active FROM review_templates ORDER BY id');
    res.json(r.rows);
  }));

  router.put('/templates/:id', coordinate, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({
      subject: z.string().trim().min(1).max(250),
      body: z.string().trim().min(1).max(10000),
      active: z.boolean(),
    }).parse(req.body);
    await tx(async (c) => {
      const before = (await c.query('SELECT subject, body, active FROM review_templates WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!before) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy mẫu thư.');
      await c.query(
        'UPDATE review_templates SET subject = $2, body = $3, active = $4, updated_by = $5, updated_at = now() WHERE id = $1',
        [id, b.subject, b.body, b.active, req.user.id],
      );
      await audit(c, req.user.id, 'REVIEW_TEMPLATE_UPDATE', 'review_template', id, before, b);
    });
    res.json({ ok: true });
  }));

  router.get('/report', requirePermission('review.coordinate', 'review.audit'), wrap(async (_req, res) => {
    res.json(await queries.report());
  }));

  router.get('/mail/outbox', coordinate, wrap(async (_req, res) => {
    const r = await pool.query(
      `SELECT id, to_email AS "to", subject, body, status, attempts, created_at AS "createdAt"
       FROM review_mail_outbox ORDER BY id DESC LIMIT 500`,
    );
    res.json(r.rows);
  }));

  router.get('/mail/inbox', coordinate, wrap(async (_req, res) => {
    const r = await pool.query(
      `SELECT m.id, m.from_email AS "from", m.subject, m.outcome, m.note, m.case_id AS "caseId", k.code AS "caseCode",
              m.received_at AS "receivedAt"
       FROM review_mail_inbound m LEFT JOIN review_cases k ON k.id = m.case_id ORDER BY m.id DESC LIMIT 500`,
    );
    res.json(r.rows);
  }));

  router.post('/mail/simulate', coordinate, wrap(async (req, res) => {
    if ((await load()).mode !== 'mock') throw new HttpError(409, 'MAIL_NOT_MOCK', 'Chỉ giả lập thư khi đang ở chế độ mô phỏng.');
    const b = z.object({
      from: z.string().trim().min(3).max(200),
      subject: z.string().max(500).default(''),
      body: z.string().max(20000).default(''),
      docType: z.enum(['TO_TRINH', 'HOP_DONG', 'PHU_LUC']).nullish(),
      messageId: z.string().max(500).nullish(),
      inReplyTo: z.string().max(500).nullish(),
      autoSubmitted: z.boolean().default(false),
      authenticated: z.boolean().default(true),
      files: z.array(z.object({ name: z.string().min(1).max(255), contentBase64: z.string() })).max(20).default([]),
    }).parse(req.body);
    const files = b.files.map((f) => ({ name: f.name, data: Buffer.from(f.contentBase64, 'base64') }));
    res.json(await processInbound({ ...b, files }));
  }));
}

module.exports = { registerAdminRoutes };
