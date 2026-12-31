// Cấu hình hạn xử lý rà soát và ngày nghỉ.
const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { wrap } = require('./http');
const repo = require('./repo');
const settings = require('./settings');

const days = z.number().int().min(1).max(30);
const body = z.object({
  slaDays: z.object({ TO_TRINH: days, HOP_DONG: days, PHU_LUC: days }),
  remindAfterDays: days,
  holidays: z.array(z.string()).max(500),
});

const view = () => ({ ...settings.current(), envHolidays: settings.envHolidays() });

function registerSettingsRoutes(router) {
  router.get('/settings', requirePermission('review.coordinate', 'review.audit'), wrap(async (_req, res) => {
    await settings.refresh(pool);
    res.json(view());
  }));

  router.put('/settings', requirePermission('review.coordinate'), wrap(async (req, res) => {
    const b = body.parse(req.body);
    const holidays = settings.cleanDates(b.holidays);
    if (holidays.length !== new Set(b.holidays).size) {
      throw new HttpError(400, 'VALIDATION', 'Ngày nghỉ không hợp lệ.');
    }
    await tx(async (c) => {
      await settings.save(c, { ...b, holidays }, req.user.id);
      await repo.log(c, req.user.id, 'SETTINGS_UPDATE', null, { ...b, holidays });
    });
    await settings.refresh(pool);
    res.json(view());
  }));
}

module.exports = { registerSettingsRoutes };
