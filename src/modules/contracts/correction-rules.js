// Bước sau sửa dữ liệu bước trước: ô trống thì bổ sung, ô đã có thì đính chính. Hàm thuần.

// [ASSUMPTION] Trường phải duyệt lại khi sửa. Đổi theo từng trường hợp thì sửa danh sách này.
const NEEDS_APPROVAL = ['amount', 'supplierName', 'l8Codes'];
const FIELDS = {
  amount: 'Giá trị', supplierName: 'Nhà cung cấp', l8Codes: 'Mã L8', l10Codes: 'Mã L10', title: 'Tên hợp đồng', division: 'Khối, Phòng ban',
  signerHsc: 'Người đại diện ký HSC', signerPartner: 'Người đại diện ký đối tác', partyType: 'Loại đối tác', form: 'Hình thức',
  content: 'Nội dung hàng hóa, dịch vụ', signedDate: 'Ngày ký', startDate: 'Ngày hiệu lực', endDate: 'Ngày hết hiệu lực',
};

// Giá trị và loại tiền đi cùng nhau.
const pick = (data, field) => (field === 'amount'
  ? (data.amount ? { amount: data.amount, currency: data.currency } : null)
  : data[field] ?? null);
const empty = (v) => v === null || v === '' || (Array.isArray(v) && !v.length);
const same = (a, b) => (empty(a) && empty(b)) || JSON.stringify(a) === JSON.stringify(b);

// base: giá trị đang có từ bước trước. Trả [{field, old, next, supplement, approval}].
function changesOf(base, data) {
  return Object.keys(FIELDS).flatMap((field) => {
    const old = pick(base, field);
    const next = pick(data, field);
    if (same(old, next)) return [];
    const supplement = empty(old);
    return [{ field, old, next, supplement, approval: !supplement && NEEDS_APPROVAL.includes(field) }];
  });
}

// Giữ giá trị cũ cho các trường còn chờ duyệt.
function holdBack(data, changes) {
  const out = { ...data };
  for (const { field, old } of changes.filter((x) => x.approval)) {
    if (field === 'amount') Object.assign(out, old);
    else out[field] = old;
  }
  return out;
}

// Giá trị bước trước của hợp đồng chưa khai, lấy từ hồ sơ rà soát.
const fromCase = (k) => ({
  title: k.title, division: k.division, supplierName: k.supplierName, amount: k.signedAmount ?? k.amount ?? 0, currency: k.currency || 'VND',
  signerHsc: k.signer, signedDate: k.signedDate, l8Codes: [k.budgetCode].filter(Boolean), l10Codes: [],
});

// Hợp đồng đã khai; mã L8 để trống thì coi như đang dùng mã của hồ sơ.
const fromRecord = (r, source) => ({ ...r, l8Codes: r.l8Codes?.length ? r.l8Codes : [source?.budgetCode].filter(Boolean) });

module.exports = { FIELDS, NEEDS_APPROVAL, changesOf, fromCase, fromRecord, holdBack };
