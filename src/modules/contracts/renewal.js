// Tự gia hạn: nhận ra điều khoản trong văn bản và tính kỳ rà soát hàng năm. Hàm thuần.
const { addDays, daysBetween } = require('./metrics');

// [ASSUMPTION] Mở rà soát 60 ngày trước hạn báo không gia hạn; tính kỳ từ 2027; mỗi lần gia hạn dài 12 tháng.
const OPEN_DAYS = 60;
const SINCE = '2027-01-01';
const SIDES = ['FAD', 'LEGAL'];

const norm = (s) => String(s).normalize('NFC').toLowerCase()
  .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ');

const DIRECT = /(?:tự động|mặc nhiên|đương nhiên)(?: được)? (?:gia hạn|tái tục|tái ký|kéo dài|tiếp tục có hiệu lực)|tự gia hạn|auto(?:matic(?:ally)?)?[- ]?(?:renew|extend)/g;
const NEGATED = /(?:không|chưa|chẳng)(?: (?:được|có|mặc nhiên|đương nhiên|tự động|áp dụng|việc))* ?$|\bnot (?:be )?$/;
const DENIED = /(?:không|chưa) (?:được )?(?:tự động |mặc nhiên |đương nhiên )?(?:được )?(?:gia hạn|tái tục)/;

// Câu kiểu "nếu không bên nào thông báo thì hợp đồng tiếp tục có hiệu lực".
const silent = (text) => /(?:nếu|trừ khi|trừ trường hợp)/.test(text)
  && /(?:không|trừ)[^.;]{0,80}(?:thông báo|ý kiến|phản đối|đề nghị|yêu cầu)/.test(text)
  && /(?:gia hạn|tiếp tục có hiệu lực|tái tục|kéo dài thêm)/.test(text);

function renews(text) {
  for (const m of text.matchAll(DIRECT)) if (!NEGATED.test(text.slice(0, m.index))) return true;
  return silent(text) && !DENIED.test(text);
}

function noticeDaysOf(text) {
  const m = /(?:trước|sớm hơn)[^.;\d]{0,40}(\d{1,3})(?: ?\([^)]*\))? ngày/.exec(text) || /(\d{1,3})(?: ?\([^)]*\))? ngày[^.;]{0,30}trước/.exec(text);
  return m ? Number(m[1]) : 0;
}

// lines: các đoạn văn. Trả {clause, noticeDays} của đoạn đầu tiên có điều khoản, không có thì null.
function detectRenewal(lines) {
  const clause = lines.find((line) => renews(norm(line)));
  return clause ? { clause: clause.slice(0, 600), noticeDays: noticeDaysOf(norm(clause)) } : null;
}

// Ngày tròn năm của mốc; 29/02 rơi vào 28/02 ở năm thường.
function inYear(anchor, year) {
  const md = anchor.slice(4);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return `${year}${md === '-02-29' && !leap ? '-02-28' : md}`;
}

function nextAnniversary(anchor, today) {
  const year = Number(today.slice(0, 4));
  const here = inYear(anchor, year);
  return here >= today ? here : inYear(anchor, year + 1);
}

// Ngày hết hạn của kỳ đang chạy: hợp đồng tự gia hạn quá ngày hết hiệu lực thì tính sang kỳ sau.
const currentEnd = (r, today) => (r.autoRenew && r.endDate && r.endDate < today ? nextAnniversary(r.endDate, today) : r.endDate);

// Kỳ rà soát hàng năm của hợp đồng đang hiệu lực, tự gia hạn; reviews là các ý kiến đã ghi của hợp đồng đó.
function annualReview(r, reviews, today) {
  if (!r.autoRenew || r.state !== 'ACTIVE') return null;
  const anchor = r.endDate || r.startDate || r.signedDate;
  if (!anchor) return null;
  const began = r.startDate || r.signedDate;
  let cycle = nextAnniversary(anchor, today);
  if (began && cycle <= began) cycle = inYear(anchor, Number(began.slice(0, 4)) + 1);
  const signed = (date) => Object.fromEntries(SIDES.map((s) => [s, reviews.find((x) => x.cycle === date && x.side === s) || null]));
  // Kỳ liền trước chưa đủ ý kiến thì vẫn giữ lại, không lặng lẽ trôi sang năm sau.
  const prev = inYear(anchor, Number(cycle.slice(0, 4)) - 1);
  if (prev >= SINCE && (!began || prev > began) && SIDES.some((s) => !signed(prev)[s])) cycle = prev;
  const deadline = addDays(cycle, -(r.noticeDays || 0));
  const sides = signed(cycle);
  const left = daysBetween(today, deadline);
  let status = 'NOT_YET';
  if (SIDES.every((s) => sides[s])) status = 'DONE';
  else if (left < 0) status = 'LATE';
  else if (left <= OPEN_DAYS) status = 'DUE';
  return { cycle, deadline, left, status, sides };
}

module.exports = { OPEN_DAYS, SIDES, annualReview, currentEnd, detectRenewal, nextAnniversary };
