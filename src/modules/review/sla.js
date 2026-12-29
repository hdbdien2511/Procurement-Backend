// Giờ làm việc HSC: 08:00-12:00, 13:00-17:00, Thứ Hai đến Thứ Sáu, giờ Việt Nam (UTC+7, không đổi giờ mùa hè).
const OFFSET = 7 * 3600000;
const MINUTE = 60000;
const DAY = 86400000;
const PERIODS = [[8 * 60, 12 * 60], [13 * 60, 17 * 60]];

// "2027-01-01, 2027-04-30" thành Set.
const parseHolidays = (text) => new Set(String(text || '').split(/[,;\s]+/).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)));

const dayStart = (date) => Math.floor((date.getTime() + OFFSET) / DAY) * DAY;
const dateKey = (localDay) => new Date(localDay).toISOString().slice(0, 10);

function isWorkingDay(localDay, holidays) {
  const weekday = new Date(localDay).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidays.has(dateKey(localDay));
}

// Các khoảng làm việc (mốc UTC) kể từ ngày của "from". Dừng sau 5 năm để tránh lặp vô hạn.
function* windows(from, holidays) {
  const first = dayStart(from);
  for (let day = first; day < first + 1830 * DAY; day += DAY) {
    if (!isWorkingDay(day, holidays)) continue;
    for (const [a, b] of PERIODS) yield [day - OFFSET + a * MINUTE, day - OFFSET + b * MINUTE];
  }
}

function addBusinessHours(from, hours, holidays = new Set()) {
  let left = hours * 60 * MINUTE;
  for (const [a, b] of windows(from, holidays)) {
    const start = Math.max(a, from.getTime());
    if (start >= b) continue;
    if (left <= b - start) return new Date(start + left);
    left -= b - start;
  }
  throw new Error('Không tính được hạn SLA.');
}

function businessHoursBetween(from, to, holidays = new Set()) {
  let total = 0;
  if (to <= from) return 0;
  for (const [a, b] of windows(from, holidays)) {
    if (a >= to.getTime()) break;
    total += Math.max(0, Math.min(b, to.getTime()) - Math.max(a, from.getTime()));
  }
  return total / 3600000;
}

// Số ngày làm việc sau ngày "from", tính cả ngày "to".
function businessDaysBetween(from, to, holidays = new Set()) {
  let n = 0;
  for (let day = dayStart(from) + DAY; day <= dayStart(to); day += DAY) if (isWorkingDay(day, holidays)) n += 1;
  return n;
}

const localYear = (date) => new Date(date.getTime() + OFFSET).getUTCFullYear();

module.exports = { addBusinessHours, businessDaysBetween, businessHoursBetween, localYear, parseHolidays };
