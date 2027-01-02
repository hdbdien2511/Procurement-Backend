// Quy tắc danh mục Main Item. Không phụ thuộc DB.
const MAX_NAME = 200;

const cleanName = (v) => String(v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
const keyOf = (v) => cleanName(v).toLowerCase();

/*
 * Lập kế hoạch nạp từ file: mỗi dòng gán một mã chi phí vào một Main Item; dòng không có mã chỉ khai Main Item.
 * rows: [{row, mainItem, costCode}]. items: [{name, active}]. codes: [{code, mainItem}].
 * Trả về {results, newItems: [tên], moves: [{code, to}]}; dòng lỗi bị bỏ qua.
 */
function planImport(rows, items, codes) {
  const itemByKey = new Map(items.map((x) => [keyOf(x.name), x]));
  const codeByKey = new Map(codes.map((x) => [x.code.toLowerCase(), x]));
  const targets = new Map();
  for (const r of rows) {
    const code = cleanName(r.costCode).toLowerCase();
    const item = keyOf(r.mainItem);
    if (code && item) targets.set(code, (targets.get(code) || new Set()).add(item));
  }

  const added = new Map();
  const moved = new Map();
  const results = rows.map((r) => {
    const name = cleanName(r.mainItem);
    const wanted = cleanName(r.costCode);
    const base = { row: r.row, mainItem: name, costCode: wanted };
    const fail = (message) => ({ ...base, status: 'error', message });
    if (!name) return fail('Thiếu tên Main Item.');
    if (name.length > MAX_NAME) return fail('Tên Main Item dài quá 200 ký tự.');
    const known = itemByKey.get(keyOf(name));
    const target = known ? known.name : added.get(keyOf(name)) || name;
    const addItem = () => { if (!known) added.set(keyOf(name), target); };
    if (!wanted) {
      const exists = known || added.has(keyOf(name));
      addItem();
      return { ...base, mainItem: target, status: exists ? 'exists' : 'create' };
    }
    const code = codeByKey.get(wanted.toLowerCase());
    if (!code) return fail(`Mã ${wanted} không có trong Danh mục.`);
    if (targets.get(wanted.toLowerCase()).size > 1) return fail(`Mã ${code.code} nằm ở nhiều Main Item trong file.`);
    const result = { ...base, mainItem: target, costCode: code.code, from: code.mainItem || null };
    if (code.mainItem === target) return { ...result, status: 'same' };
    if (known && !known.active) return fail(`Main Item ${target} đã ngừng dùng.`);
    addItem();
    moved.set(code.code, target);
    return { ...result, status: code.mainItem ? 'move' : 'assign' };
  });

  return { results, newItems: [...added.values()], moves: [...moved].map(([code, to]) => ({ code, to })) };
}

module.exports = { MAX_NAME, cleanName, keyOf, planImport };
