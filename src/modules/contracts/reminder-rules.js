// Mốc cần nhắc của hợp đồng đang hiệu lực. Hàm thuần; mỗi khóa chỉ được nhắc một lần.
const { LIMITS, addDays, daysBetween } = require('./metrics');

const URGENT_DAYS = 7;
const vn = (d) => d.split('-').reverse().join('/');

// Đợt nhắc hiện tại theo số ngày còn lại; null nếu chưa tới.
const stage = (left, first) => {
  if (left < 0) return 'late';
  if (left <= URGENT_DAYS) return 'urgent';
  return left <= first ? 'early' : null;
};

function dueItems(records, milestones, today) {
  const items = [];
  for (const r of records) {
    if (r.state !== 'ACTIVE') continue;
    const add = (kind, date, step, left, late, soon) => {
      if (!step) return;
      items.push({
        key: `${r.id}:${kind}:${date}:${step}`, recordId: r.id, ownerName: r.ownerName, left,
        text: `${r.number} (${r.supplierName}): ${left < 0 ? late : soon}`,
      });
    };
    if (r.endDate) {
      const left = daysBetween(today, r.endDate);
      // Mốc 30 ngày tách riêng để nhắc lại sau mốc 90 ngày.
      const step = left > URGENT_DAYS && left <= 30 ? 'month' : stage(left, LIMITS.expiringDays);
      add('end', r.endDate, step, left, `hết hiệu lực từ ${vn(r.endDate)}, chưa thanh lý`, `hết hiệu lực ${vn(r.endDate)}, còn ${left} ngày`);
      if (r.autoRenew && left >= 0) {
        const deadline = addDays(r.endDate, -r.noticeDays);
        const noticeLeft = daysBetween(today, deadline);
        add('notice', deadline, stage(noticeLeft, LIMITS.noticeLeadDays), noticeLeft,
          `đã qua hạn báo không gia hạn (${vn(deadline)})`, `còn ${noticeLeft} ngày để báo không gia hạn (hạn ${vn(deadline)})`);
      }
    }
    if (r.guaranteeExpiry) {
      const left = daysBetween(today, r.guaranteeExpiry);
      add('guarantee', r.guaranteeExpiry, stage(left, LIMITS.guaranteeDays), left,
        `bảo lãnh đã hết hạn ${vn(r.guaranteeExpiry)}`, `bảo lãnh hết hạn ${vn(r.guaranteeExpiry)}, còn ${left} ngày`);
    }
    for (const m of milestones.filter((x) => x.recordId === r.id && !x.paidOn)) {
      const left = daysBetween(today, m.dueDate);
      add(`pay:${m.title}`, m.dueDate, stage(left, URGENT_DAYS), left,
        `đợt "${m.title}" quá hạn thanh toán từ ${vn(m.dueDate)}`, `đợt "${m.title}" đến hạn thanh toán ${vn(m.dueDate)}`);
    }
  }
  return items.sort((a, b) => a.left - b.left);
}

module.exports = { dueItems };
