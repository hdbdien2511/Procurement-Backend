const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { REVIEWERS, idOf, wrap } = require('./http');
const parts = require('./parts');

const draft = z.object({
  result: z.enum(['DAT', 'BO_SUNG', 'TU_CHOI']),
  reason: z.string().max(5000).nullish(),
  templateId: z.number().int().nullish(),
  fileIds: z.array(z.number().int()).max(50).default([]),
  summary: z.string().trim().max(2000).nullish(),
});

function registerPartRoutes(router) {
  router.post('/parts/:partId/claim', requirePermission(...REVIEWERS), wrap(async (req, res) => {
    const id = idOf(req.params.partId);
    await tx((c) => parts.claim(c, req.user, id));
    res.json({ ok: true });
  }));

  router.post('/parts/:partId/assign', requirePermission('review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.partId);
    const b = z.object({ userId: z.number().int().positive() }).parse(req.body);
    await tx((c) => parts.assign(c, req.user, id, b.userId));
    res.json({ ok: true });
  }));

  router.get('/parts/:partId/assignees', requirePermission('review.coordinate'), wrap(async (req, res) => {
    res.json(await parts.assignees(pool, req.user, idOf(req.params.partId)));
  }));

  router.post('/parts/:partId/preview', requirePermission(...REVIEWERS), wrap(async (req, res) => {
    const id = idOf(req.params.partId);
    const b = draft.parse(req.body);
    res.json(await tx((c) => parts.preview(c, req.user, id, b)));
  }));

  router.post('/parts/:partId/decision', requirePermission(...REVIEWERS), wrap(async (req, res) => {
    const id = idOf(req.params.partId);
    const b = draft.extend({ round: z.number().int() }).parse(req.body);
    const status = await tx((c) => parts.decide(c, req.user, id, b));
    res.json({ ok: true, status });
  }));
}

module.exports = { registerPartRoutes };
