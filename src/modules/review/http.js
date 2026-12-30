const { z } = require('zod');
const { pool } = require('../../shared/db');
const { h } = require('../../shared/http');
const repo = require('./repo');

const { CONFIRM, SUBMIT } = require('./rules');

const ANY = [...SUBMIT, ...CONFIRM, 'review.finance', 'review.legal', 'review.coordinate', 'review.audit', 'review_case.approve'];
const REVIEWERS = ['review.finance', 'review.legal'];

const idOf = (value) => z.coerce.number().int().positive().parse(value);

// Lần bị từ chối quyền trên hồ sơ được ghi nhật ký ngoài giao dịch đã rollback (QT03-E1).
const wrap = (fn) => h(async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e.status === 403) await repo.log(pool, req.user.id, 'DENIED', null, { method: req.method, path: req.path });
    throw e;
  }
});

module.exports = { ANY, REVIEWERS, idOf, wrap };
