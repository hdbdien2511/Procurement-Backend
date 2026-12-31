// Hạn xử lý và ngày nghỉ (bảng review_settings). Đọc đồng bộ từ bộ đệm, làm mới bằng refresh().
const { config } = require('../../shared/config');
const { pool } = require('../../shared/db');
const { parseHolidays } = require('./sla');

const HOURS_PER_DAY = 8;
const DEFAULTS = { slaDays: { TO_TRINH: 3, HOP_DONG: 5, PHU_LUC: 3 }, remindAfterDays: 3, holidays: [] };

let cache = DEFAULTS;

const current = () => cache;
const envHolidays = () => [...parseHolidays(config.reviewHolidays)].sort();
const holidays = () => new Set([...envHolidays(), ...cache.holidays]);
const slaHours = (docType) => (cache.slaDays[docType] || 0) * HOURS_PER_DAY;

async function refresh(c = pool) {
  const row = (await c.query(
    `SELECT sla_days_to_trinh AS "toTrinh", sla_days_hop_dong AS "hopDong", sla_days_phu_luc AS "phuLuc",
            remind_after_days AS "remindAfterDays", holidays::text[] AS holidays
     FROM review_settings WHERE id = 1`,
  )).rows[0];
  cache = row ? {
    slaDays: { TO_TRINH: row.toTrinh, HOP_DONG: row.hopDong, PHU_LUC: row.phuLuc },
    remindAfterDays: row.remindAfterDays,
    holidays: row.holidays,
  } : DEFAULTS;
  return cache;
}

// Ngày sai (vd 30/02) thì bỏ, trả về danh sách không trùng, đã xếp.
const cleanDates = (list) => [...new Set(list)]
  .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d))
  .sort();

async function save(c, b, userId) {
  await c.query(
    `INSERT INTO review_settings (id, sla_days_to_trinh, sla_days_hop_dong, sla_days_phu_luc, remind_after_days, holidays, updated_by)
     VALUES (1,$1,$2,$3,$4,$5,$6)
     ON CONFLICT (id) DO UPDATE SET sla_days_to_trinh = $1, sla_days_hop_dong = $2, sla_days_phu_luc = $3,
       remind_after_days = $4, holidays = $5, updated_by = $6, updated_at = now()`,
    [b.slaDays.TO_TRINH, b.slaDays.HOP_DONG, b.slaDays.PHU_LUC, b.remindAfterDays, b.holidays, userId],
  );
}

module.exports = { cleanDates, current, envHolidays, holidays, refresh, save, slaHours };
