// Đọc bảng Excel/CSV hợp đồng cũ: mỗi hợp đồng một hoặc nhiều dòng (mỗi dòng thêm một đợt thanh toán).
const { paymentProblem, problem } = require('./checks');
const { isIsoDate } = require('../../shared/dates');

const MAX_ROWS = 3000;
// [khóa, tiêu đề cột, kiểu]. Tiêu đề phải khớp tệp mẫu ở Frontend.
const COLUMNS = [
  ['number', 'Số hợp đồng', 'text'], ['title', 'Tên hợp đồng', 'text'], ['supplierName', 'Nhà cung cấp', 'text'],
  ['amount', 'Giá trị', 'money'], ['currency', 'Tiền tệ', 'currency'], ['division', 'Khối, Phòng ban', 'text'],
  ['ownerName', 'Người phụ trách', 'text'], ['parentNumber', 'Số hợp đồng gốc', 'text'], ['signedDate', 'Ngày ký', 'date'],
  ['startDate', 'Ngày hiệu lực', 'date'], ['endDate', 'Ngày hết hiệu lực', 'date'], ['autoRenew', 'Tự gia hạn', 'yesno'],
  ['noticeDays', 'Số ngày báo trước', 'int'], ['guaranteeAmount', 'Giá trị bảo lãnh', 'money'],
  ['guaranteeExpiry', 'Bảo lãnh hết hạn', 'date'], ['warrantyEnd', 'Bảo hành đến', 'date'], ['state', 'Tình trạng', 'state'],
  ['note', 'Ghi chú', 'text'], ['signerHsc', 'Người đại diện ký HSC', 'text'], ['signerPartner', 'Người đại diện ký đối tác', 'text'],
  ['partyType', 'Loại đối tác', 'party'], ['form', 'Hình thức', 'form'], ['content', 'Nội dung hàng hóa, dịch vụ', 'text'],
  ['l8Codes', 'Mã L8', 'list'], ['l10Codes', 'Mã L10', 'list'], ['reviewedOutside', 'Đã rà soát ngoài hệ thống', 'yesno'],
];
const STEP_COLUMNS = [
  ['kind', 'Loại đợt', 'kind'], ['title', 'Nội dung đợt', 'text'], ['dueDate', 'Đến hạn', 'date'], ['amount', 'Số tiền đợt', 'money'],
  ['acceptedOn', 'Ngày nghiệm thu', 'date'], ['paidOn', 'Ngày trả', 'date'], ['paidAmount', 'Số tiền đã trả', 'money'],
];

const plain = (v) => String(v ?? '').normalize('NFC').trim().toLowerCase();
const headerKey = (v) => plain(v).replace(/[\s_*]+/g, '');
const empty = (v) => v === undefined || v === null || String(v).trim() === '';

const CHOICES = {
  currency: { vnd: 'VND', usd: 'USD', hkd: 'HKD' },
  yesno: { 'có': true, x: true, 1: true, 'không': false, 0: false },
  state: { 'hiệu lực': 'ACTIVE', 'đã thanh lý': 'CLOSED', 'chấm dứt sớm': 'TERMINATED' },
  party: { 'tổ chức': 'ORG', 'cá nhân': 'PERSON' },
  form: {
    'hợp đồng nguyên tắc': 'NGUYEN_TAC', 'nguyên tắc': 'NGUYEN_TAC', 'mua đứt bán đoạn': 'TRON_GOI', 'theo đơn giá, khối lượng': 'DON_GIA',
    'dịch vụ định kỳ': 'DICH_VU_KY', 'thuê': 'THUE', 'khác': 'KHAC',
  },
  kind: { 'tạm ứng': 'TAM_UNG', 'thanh toán': 'THANH_TOAN', 'giữ lại': 'GIU_LAI' },
};

function toDate(v) {
  let parts;
  if (typeof v === 'number') {
    if (v < 1 || v > 80000) return undefined;
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (m) parts = [m[3], m[2], m[1]];
  else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) parts = [m[1], m[2], m[3]];
  else return undefined;
  const iso = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : undefined;
}

// Nhận 1250000, "1.250.000", "1,250,000", "1.250.000,5".
function toMoney(v) {
  if (typeof v === 'number') return Math.round(v * 100) / 100;
  let s = String(v).replace(/\s/g, '');
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
  else if (/^\d+([.,]\d{1,2})?$/.test(s)) s = s.replace(',', '.');
  else return undefined;
  return Number(s);
}

function convert(type, v) {
  if (type === 'text') return String(v).trim();
  if (type === 'list') return String(v).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  if (type === 'date') return toDate(v);
  if (type === 'money') return toMoney(v);
  if (type === 'int') return /^\d+$/.test(String(v).trim()) ? Number(v) : undefined;
  return CHOICES[type][plain(v)];
}

// Trả về {values, errors} của các cột có nội dung.
function readCells(cells, columns, index) {
  const values = {};
  const errors = [];
  for (const [key, header, type] of columns) {
    const raw = cells[index.get(headerKey(header))];
    if (empty(raw)) continue;
    const value = convert(type, raw);
    if (value === undefined) errors.push(`cột "${header}" không đọc được giá trị "${String(raw).trim()}"`);
    else values[key] = value;
  }
  return { values, errors };
}

function group(rows) {
  const data = rows.map((cells, i) => ({ cells, row: i + 1 })).filter((r) => r.cells.some((c) => !empty(c)));
  if (data.length < 2) throw new Error('Tệp cần dòng tiêu đề và ít nhất một dòng hợp đồng.');
  if (data.length - 1 > MAX_ROWS) throw new Error(`Tối đa ${MAX_ROWS} dòng mỗi lần nạp.`);
  const index = new Map(data[0].cells.map((h, i) => [headerKey(h), i]));
  const lacking = ['Số hợp đồng', 'Tên hợp đồng', 'Nhà cung cấp', 'Giá trị'].filter((h) => !index.has(headerKey(h)));
  if (lacking.length) throw new Error(`Thiếu cột: ${lacking.join(', ')}.`);

  const groups = new Map();
  for (const { cells, row } of data.slice(1)) {
    const head = readCells(cells, COLUMNS, index);
    const step = readCells(cells, STEP_COLUMNS, index);
    const key = head.values.number ? plain(head.values.number) : `dong-${row}`;
    let g = groups.get(key);
    if (!g) {
      g = { number: head.values.number || '', rows: [], values: head.values, steps: [], errors: [] };
      groups.set(key, g);
    } else {
      for (const [k, header] of COLUMNS) {
        if (k !== 'number' && head.values[k] !== undefined && String(head.values[k]) !== String(g.values[k])) {
          g.errors.push(`Dòng ${row}: cột "${header}" khác dòng ${g.rows[0]}`);
        }
      }
    }
    g.rows.push(row);
    g.errors.push(...[...head.errors, ...step.errors].map((e) => `Dòng ${row}: ${e}`));
    if (Object.keys(step.values).length || step.errors.length) g.steps.push({ row, kind: 'THANH_TOAN', ...step.values });
  }
  return [...groups.values()];
}

// Độ dài tối đa của cột chữ, khớp ràng buộc khi khai tay.
const LENGTHS = { number: 100, title: 300, supplierName: 200, ownerName: 200, note: 2000, signerHsc: 200, signerPartner: 200, content: 2000 };
const DEFAULTS = {
  currency: 'VND', autoRenew: false, noticeDays: 0, state: 'ACTIVE', ownerName: null, signedDate: null, startDate: null,
  endDate: null, guaranteeAmount: null, guaranteeExpiry: null, warrantyEnd: null, note: null, signerHsc: null, signerPartner: null, partyType: null, form: null,
  content: null, l8Codes: [], l10Codes: [], reviewedOutside: false,
};
const STEP_DEFAULTS = { acceptedOn: null, paidOn: null, paidAmount: null };

function faults(values, steps) {
  const header = (list, key) => list.find(([k]) => k === key)[1];
  const list = ['number', 'title', 'supplierName', 'amount'].filter((k) => values[k] === undefined)
    .map((k) => `Thiếu cột "${header(COLUMNS, k)}"`);
  for (const [k, max] of Object.entries(LENGTHS)) {
    if (values[k]?.length > max) list.push(`Cột "${header(COLUMNS, k)}" dài quá ${max} ký tự`);
  }
  for (const k of ['l8Codes', 'l10Codes']) {
    if (values[k]?.length > 30 || values[k]?.some((code) => code.length > 50)) list.push(`Cột "${header(COLUMNS, k)}" tối đa 30 mã, mỗi mã 50 ký tự`);
  }
  if (values.noticeDays > 3650) list.push('Số ngày báo trước tối đa 3650');
  if (steps.length > 60) list.push('Tối đa 60 đợt thanh toán một hợp đồng');
  for (const s of steps) {
    for (const k of ['title', 'dueDate', 'amount']) if (s[k] === undefined) list.push(`Dòng ${s.row}: thiếu cột "${header(STEP_COLUMNS, k)}"`);
    if (s.title?.length > 200) list.push(`Dòng ${s.row}: nội dung đợt dài quá 200 ký tự`);
  }
  return list;
}

function build(g, divisions) {
  if (g.errors.length) return { error: g.errors.join('; ') };
  const { parentNumber, division, ...values } = g.values;
  const found = division ? divisions.find((d) => plain(d.code) === plain(division) || plain(d.name) === plain(division)) : null;
  if (division && !found) return { error: `Không có Khối, Phòng ban "${division}" trong danh mục` };
  const invalid = faults(values, g.steps);
  if (invalid.length) return { error: invalid.join('; ') };
  const data = {
    ...DEFAULTS, ...values, division: found?.code || null,
    milestones: g.steps.map(({ row, ...s }) => ({ ...STEP_DEFAULTS, ...s })),
  };
  const error = problem(data) || paymentProblem(data, new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10));
  return error ? { error } : { data, parentNumber: parentNumber || null };
}

// existing: hợp đồng đã có [{id, number, parentId}]. ready xếp hợp đồng gốc trước phụ lục.
function parseImport(rows, { divisions, existing }) {
  const known = new Map(existing.map((r) => [plain(r.number), r]));
  const entries = group(rows).map((g) => {
    const result = { number: g.number, title: g.values.title || '', rows: g.rows, steps: g.steps.length, status: 'new', message: '' };
    if (g.number && known.has(plain(g.number))) return { result: { ...result, status: 'duplicate', message: 'Số hợp đồng đã có, không ghi đè' } };
    const built = build(g, divisions);
    return built.error ? { result: { ...result, status: 'error', message: built.error } } : { result, ...built };
  });

  const valid = new Map(entries.filter((e) => e.data && !e.parentNumber).map((e) => [plain(e.data.number), e]));
  for (const e of entries.filter((x) => x.data && x.parentNumber)) {
    const key = plain(e.parentNumber);
    const parent = known.get(key);
    let error = null;
    if (parent ? parent.parentId : !valid.has(key)) {
      error = `Số hợp đồng gốc "${e.parentNumber}" không có, đang lỗi hoặc chính nó là phụ lục`;
    }
    if (error) {
      e.result.status = 'error';
      e.result.message = error;
      delete e.data;
    } else e.parentId = parent?.id || null;
  }
  const ready = entries.filter((e) => e.data).sort((a, b) => Boolean(a.parentNumber) - Boolean(b.parentNumber))
    .map(({ data, parentNumber, parentId }) => ({ data, parentNumber, parentId: parentId || null }));
  return { results: entries.map((e) => e.result), ready };
}

module.exports = { COLUMNS, MAX_ROWS, STEP_COLUMNS, parseImport, toDate, toMoney };
