// Logic luồng phê duyệt, không phụ thuộc DB. Mockup dùng chung file này nên không require module khác.

// Vai trò duyệt mặc định. Server lấy danh sách thực tế từ quyền `<loại>.approve`; SUPER_ADMIN và ADMIN không bao giờ được duyệt.
const APPROVER_ROLES = {
  budget_plan: ['BUDGET_OWNER', 'FAD_BUDGET', 'GROUP_DIRECTOR', 'APPROVER', 'EXECUTIVE'],
  budget_adjustment: ['BUDGET_OWNER', 'FAD_BUDGET', 'APPROVER', 'EXECUTIVE'],
  supplier: ['BMS_MANAGER', 'FAD_SUPPLIER', 'APPROVER', 'EXECUTIVE'],
  supplier_evaluation: ['BMS_MANAGER', 'APPROVER', 'EXECUTIVE'],
  supplier_list: ['BUDGET_OWNER', 'FAD_BUDGET', 'GROUP_DIRECTOR'],
  to_trinh: ['SUBMISSION_CONFIRMER', 'BUDGET_OWNER', 'GROUP_DIRECTOR', 'APPROVER', 'EXECUTIVE'],
  hop_dong: ['CONTRACT_CONFIRMER', 'BUDGET_OWNER', 'GROUP_DIRECTOR', 'APPROVER', 'EXECUTIVE'],
  phu_luc: ['CONTRACT_CONFIRMER', 'BUDGET_OWNER', 'GROUP_DIRECTOR', 'APPROVER', 'EXECUTIVE'],
};

// Tờ trình, hợp đồng, phụ lục dùng chung một quyền duyệt.
const REVIEW_TYPES = ['to_trinh', 'hop_dong', 'phu_luc'];
const permType = (type) => (REVIEW_TYPES.includes(type) ? 'review_case' : type);

const MAX_STEPS = 30;
// Bước Lập là người tạo hồ sơ, không nằm trong cấu hình.
const STEP_KINDS = ['CONTROL', 'APPROVE'];

// Loại hồ sơ gắn Phòng ban: được đặt mẫu riêng theo Khối/Phòng và điều kiện theo dòng ngân sách.
const SCOPED_TYPES = ['budget_plan', 'budget_adjustment', 'supplier_list', ...REVIEW_TYPES];
const SCOPE_TYPES = ['DEFAULT', 'GROUP', 'DIVISION'];
// Số ngày làm việc xử lý một bước khi mẫu không khai riêng.
const DEFAULT_SLA_DAYS = 5;
const MAX_SLA_DAYS = 365;

// Cấu hình và hồ sơ cũ chưa có kind: bước cuối, và bước không ngưỡng sau cùng, là Phê duyệt; còn lại là Kiểm soát.
function withKinds(steps) {
  const always = steps.map((s) => s.minAmount).lastIndexOf(null);
  return steps.map((s, i) => (s.kind ? s : { ...s, kind: i === steps.length - 1 || i === always ? 'APPROVE' : 'CONTROL' }));
}

// Phần rà soát của tờ trình, hợp đồng, phụ lục là bước cấu hình có part; các bước này chạy song song trước phê duyệt.
const REVIEW_PARTS = ['FINANCE', 'LEGAL'];
const reviewStep = (part, role, slaDays) => ({
  id: `r-${part.toLowerCase()}`, name: part === 'LEGAL' ? 'Rà soát Pháp chế' : 'Rà soát Tài chính', role, part, kind: 'CONTROL', minAmount: null, slaDays,
});

function defaultSteps(type, adHocThreshold) {
  const step = (id, name, role, kind, minAmount = null, extra = {}) => ({ id, name, role, kind, minAmount, ...extra });
  return {
    budget_plan: [
      step('s1', 'GĐNV review', 'BUDGET_OWNER', 'CONTROL'),
      step('s2', 'FAD review', 'FAD_BUDGET', 'APPROVE'),
      // Khối không có GĐĐH thì FAD rà soát đạt là đã duyệt.
      step('s3', 'GĐĐH Khối phê duyệt', 'GROUP_DIRECTOR', 'APPROVE', null, { optional: true }),
    ],
    budget_adjustment: [step('s1', 'FAD ngân sách duyệt', 'FAD_BUDGET', 'APPROVE')],
    supplier: [
      step('s1', 'BMS thẩm định', 'BMS_MANAGER', 'APPROVE'),
      step('s2', 'Người phê duyệt', 'APPROVER', 'APPROVE', adHocThreshold),
    ],
    supplier_evaluation: [step('s1', 'Ban Mua sắm phê duyệt', 'BMS_MANAGER', 'APPROVE')],
    supplier_list: [
      step('s1', 'GĐNV rà soát', 'BUDGET_OWNER', 'CONTROL'),
      step('s2', 'FAD rà soát', 'FAD_BUDGET', 'CONTROL'),
      step('s3', 'GĐĐH Khối duyệt', 'GROUP_DIRECTOR', 'APPROVE', null, { optional: true }),
    ],
    to_trinh: [reviewStep('FINANCE', 'FAD_CHECKER_1', 3), step('s1', 'FAD phê duyệt', 'SUBMISSION_CONFIRMER', 'APPROVE')],
    hop_dong: [reviewStep('FINANCE', 'FAD_ACCOUNTANT', 5), reviewStep('LEGAL', 'LEGAL_REVIEWER', 5), step('s1', 'FAD phê duyệt', 'CONTRACT_CONFIRMER', 'APPROVE')],
    phu_luc: [reviewStep('FINANCE', 'FAD_ACCOUNTANT', 3), reviewStep('LEGAL', 'LEGAL_REVIEWER', 3), step('s1', 'FAD phê duyệt', 'CONTRACT_CONFIRMER', 'APPROVE')],
  }[type];
}

// Bước Lập và Phê duyệt của phiếu dự toán, ADMIN tùy chỉnh theo từng phạm vi.
// creatorRole null: ai có quyền lập đều gửi được. approval SIGNED chỉ còn ở phiếu đã gửi theo vòng ký cũ.
const DEFAULT_PLAN_OPTIONS = { prepareName: '', creatorRole: null, approveName: '', approval: 'SYSTEM', confirmRole: null };
const planOptions = (options) => ({ ...DEFAULT_PLAN_OPTIONS, ...(options || {}) });

// Cách xử lý khi không đồng ý, chọn theo từng bước ở những loại có cả Trả lại và Từ chối.
const FAIL_TYPES = ['budget_plan', ...REVIEW_TYPES];
const FAIL_MODES = ['BOTH', 'RETURN', 'REJECT'];
const failAllowed = (step, decision) => !step?.onFail || step.onFail === 'BOTH' || step.onFail === decision;

const hasMin = (s) => s.minAmount !== null && s.minAmount !== undefined;
const hasMax = (s) => s.maxAmount !== null && s.maxAmount !== undefined;

// Trả về thông báo lỗi, hoặc null nếu cấu hình hợp lệ.
// Chỉ chặn dữ liệu sai. Luồng thiếu bước Phê duyệt hay chỉ định trùng người thì màn cấu hình cảnh báo, ADMIN quyết.
function validateSteps(type, steps, allowedRoles, consultGroups = []) {
  const roles = APPROVER_ROLES[type] && (allowedRoles || APPROVER_ROLES[type]);
  if (!roles) return 'Loại hồ sơ không hợp lệ.';
  // Tờ trình, hợp đồng, phụ lục được để trống luồng: rà soát đạt là trình ký.
  if (!Array.isArray(steps) || (!steps.length && !REVIEW_TYPES.includes(type))) return 'Luồng cần ít nhất một bước.';
  if (steps.length > MAX_STEPS) return `Luồng tối đa ${MAX_STEPS} bước.`;
  const ids = new Set();
  const reviewed = new Set();
  for (const [i, s] of steps.entries()) {
    const at = `Bước ${i + 1}`;
    if (!s || typeof s.id !== 'string' || !s.id || ids.has(s.id)) return `${at}: mã bước bị trống hoặc trùng.`;
    ids.add(s.id);
    if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 100) return `${at}: tên bước từ 1 đến 100 ký tự.`;
    if (!roles.includes(s.role) && !(s.part && !allowedRoles)) return `${at}: vai trò ${s.role} không được duyệt loại hồ sơ này.`;
    if (!STEP_KINDS.includes(s.kind)) return `${at}: chọn Kiểm soát hoặc Phê duyệt.`;
    if (s.minAmount !== null && !(Number.isFinite(s.minAmount) && s.minAmount >= 0)) return `${at}: ngưỡng giá trị không hợp lệ.`;
    if (hasMax(s) && !(Number.isFinite(s.maxAmount) && s.maxAmount >= 0)) return `${at}: ngưỡng giá trị không hợp lệ.`;
    if (hasMin(s) && hasMax(s) && s.maxAmount <= s.minAmount) return `${at}: khoảng giá trị không hợp lệ.`;
    if (s.onFail && s.onFail !== 'BOTH' && !(FAIL_TYPES.includes(type) && FAIL_MODES.includes(s.onFail))) {
      return `${at}: loại hồ sơ này chỉ có Từ chối.`;
    }
    // Nơi trả về đặt sẵn: người lập, hoặc một bước đứng trước trong luồng.
    if (s.returnTo && !(type === 'budget_plan' && (s.returnTo === 'CREATOR' || steps.slice(0, i).some((x) => x.id === s.returnTo)))) {
      return `${at}: nơi trả về phải là người lập hoặc một bước đứng trước.`;
    }
    if (s.externalRole && !(EXTERNAL_TYPES.includes(type) && s.kind === 'APPROVE' && roles.includes(s.externalRole))) {
      return `${at}: vai trò ghi nhận ký ngoài không hợp lệ, chỉ đặt cho bước Phê duyệt.`;
    }
    if (s.slaDays !== undefined && !(Number.isInteger(s.slaDays) && s.slaDays >= 1 && s.slaDays <= MAX_SLA_DAYS)) {
      return `${at}: thời hạn xử lý từ 1 đến ${MAX_SLA_DAYS} ngày làm việc.`;
    }
    if (!SCOPED_TYPES.includes(type) && (s.onlyNew || s.consultGroup || s.optional)) return `${at}: điều kiện này chỉ dùng cho ngân sách.`;
    if (REVIEW_TYPES.includes(type) && (s.onlyNew || s.consultGroup)) return `${at}: điều kiện này chỉ dùng cho ngân sách.`;
    if (s.part) {
      if (!REVIEW_TYPES.includes(type) || !REVIEW_PARTS.includes(s.part)) return `${at}: chỉ tờ trình, hợp đồng, phụ lục có bước rà soát Tài chính, Pháp chế.`;
      if (reviewed.has(s.part)) return `${at}: mỗi phần rà soát chỉ một bước.`;
      reviewed.add(s.part);
      if (s.minAmount !== null || hasMax(s) || s.externalRole || s.optional) return `${at}: bước rà soát không đặt điều kiện hay ký ngoài.`;
    }
    if (!s.part && s.userId !== undefined && s.userId !== null) {
      if (!SCOPED_TYPES.includes(type)) return `${at}: loại hồ sơ này không chỉ định người duyệt.`;
      if (!(Number.isInteger(s.userId) && s.userId > 0)) return `${at}: người được chỉ định không hợp lệ.`;
    }
    if (!s.part && s.userIds?.length) {
      if (!SCOPED_TYPES.includes(type)) return `${at}: loại hồ sơ này không chỉ định người duyệt.`;
      if (!s.userIds.every((id) => Number.isInteger(id) && id > 0)) return `${at}: người được chỉ định không hợp lệ.`;
    }
    if (type !== 'budget_plan' && (s.canAdjust !== undefined || s.deadlineKey)) return `${at}: chỉnh số và mốc nhắc hạn chỉ dùng cho phiếu ngân sách.`;
    if (s.consultGroup && !consultGroups.includes(s.consultGroup)) return `${at}: nhóm thẩm định không hợp lệ.`;
    if (type === 'supplier_list' && (s.onlyNew || s.consultGroup)) return `${at}: điều kiện này chỉ dùng cho ngân sách.`;
    if (type === 'supplier_list' && (hasMin(s) || hasMax(s))) return `${at}: danh sách NCC không có giá trị tiền, không đặt ngưỡng.`;
    if (type === 'supplier_evaluation' && (hasMin(s) || hasMax(s))) return `${at}: đánh giá NCC không có giá trị tiền, không đặt ngưỡng.`;
  }
  return null;
}

// Chụp lại các bước áp dụng cho một hồ sơ, đổi cấu hình sau đó không ảnh hưởng hồ sơ đang chạy.
// context: số tiền, hoặc {amount, hasNew, consultGroups}.
function buildFlow(steps, context) {
  const { amount, hasNew = false, consultGroups = [] } = typeof context === 'number' ? { amount: context } : context;
  return withKinds(steps)
    .filter((s) => !s.part)
    .filter((s) => (s.minAmount === null || amount > s.minAmount)
      && (!hasMax(s) || amount <= s.maxAmount)
      && (!s.onlyNew || hasNew)
      && (!s.consultGroup || consultGroups.includes(s.consultGroup)))
    .map((s) => ({
      id: s.id, name: s.name, role: s.role, kind: s.kind, slaDays: s.slaDays || DEFAULT_SLA_DAYS, ...(s.optional ? { optional: true } : {}), ...(s.userIds?.length ? { userIds: s.userIds } : s.userId ? { userId: s.userId } : {}),
      ...(s.externalRole ? { externalRole: s.externalRole } : {}),
      ...(s.onFail && s.onFail !== 'BOTH' ? { onFail: s.onFail } : {}),
      ...(s.returnTo ? { returnTo: s.returnTo } : {}),
      // Công tắc của bước: chỉ chụp khi ADMIN đã đặt, để trống thì theo mặc định.
      ...Object.fromEntries(['allowSelf', 'allowRepeat', 'canAdjust', 'deadlineKey'].filter((k) => s[k] !== undefined).map((k) => [k, s[k]])),
    }));
}

// Mẫu cụ thể nhất: Phòng ban, rồi Khối, rồi mặc định. Trả về null nếu chưa cấu hình mẫu nào khớp.
function pickTemplate(templates, { division, groupName } = {}) {
  const find = (type, value) => templates.find((t) => t.scopeType === type && t.scopeValue === value);
  return (division && find('DIVISION', division)) || (groupName && find('GROUP', groupName)) || find('DEFAULT', '') || null;
}

// Cộng số ngày làm việc, bỏ thứ Bảy, Chủ nhật theo giờ Việt Nam. Chưa trừ ngày lễ.
function addWorkingDays(from, days) {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setTime(d.getTime() + 86400000);
    const weekday = new Date(d.getTime() + 7 * 3600000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return d;
}

// Ghi hạn xử lý vào bước đang chờ.
function stamp(flow, index, now = new Date()) {
  return flow.map((s, i) => (i === index ? { ...s, dueAt: addWorkingDays(now, s.slaDays || DEFAULT_SLA_DAYS).toISOString() } : s));
}

// Ký ngoài hệ thống: một người ghi nhận kèm bằng chứng, người thứ hai xác nhận thì bước mới xong.
const EXTERNAL_TYPES = ['budget_plan', ...REVIEW_TYPES];

// Những người được chỉ định cho bước; một người trong số đó xử lý là xong. userId là dữ liệu cũ chỉ một người.
const namedOn = (step) => (step?.userIds?.length ? step.userIds : step?.userId ? [step.userId] : []);

// Vai trò xem mọi Phòng ban, dùng khi người gọi không truyền user.globalRoles.
const DEFAULT_GLOBAL_ROLES = ['FAD_BUDGET', 'APPROVER', 'EXECUTIVE'];

// Người lập, sửa có được tự xử lý bước này không. ADMIN đặt theo từng bước; để trống thì chỉ bước xác nhận
// của GĐNV/TPNV trên phiếu ngân sách được tự xử lý.
const selfAllowed = (type, step) => step.allowSelf ?? (type === 'budget_plan' && step.role === 'BUDGET_OWNER' && step.kind === 'CONTROL');

// Người đang xử lý bước này có được chỉnh số trên phiếu không. Để trống thì bước của FAD ngân sách được.
const adjustStep = (step) => Boolean(step) && (step.canAdjust ?? step.role === 'FAD_BUDGET');

/*
 * Xét người dùng với bước hiện tại, theo vai trò của chính họ rồi đến các ủy quyền họ nhận.
 * ctx: {creatorIds, division, type, amount}. Chỉ truyền amount khi phê duyệt: trả lại hay từ chối không bị hạn mức chặn.
 * Trả về {code, onBehalfOf}; code = null nghĩa là được xử lý.
 */
function evaluate(flow, index, user, { creatorIds, division, type, amount }) {
  const step = flow && flow[index];
  const deny = (code) => ({ code, onBehalfOf: null });
  if (!step) return deny('BAD_STATE');
  if (user.isSystem) return deny('FORBIDDEN_ROLE');
  if (step.external && !step.external.confirmedBy) return deny('PENDING_EVIDENCE');
  if (type && user.rolePerms && !(user.rolePerms[step.role] || []).includes(`${type}.approve`)) return deny('FORBIDDEN_ROLE');

  const candidates = [];
  // Bước chỉ định người: chỉ người đó, hoặc người được họ ủy quyền.
  const chosen = namedOn(step);
  const named = (id) => !chosen.length || chosen.includes(id);
  if (user.roles.includes(step.role) && named(user.id)) candidates.push({ from: null, divisions: user.divisions });
  for (const d of user.delegations || []) {
    if (d.role === step.role && named(d.fromUserId)) candidates.push({ from: d.fromUserId, divisions: d.divisions });
  }
  const limit = user.limits && user.limits[step.role] && user.limits[step.role][type];
  // ADMIN đã chọn đích danh người duyệt thì không đòi gán thêm Phòng ban.
  const global = chosen.length > 0 || (user.globalRoles || DEFAULT_GLOBAL_ROLES).includes(step.role);

  let first = null;
  for (const { from, divisions } of candidates) {
    const people = from === null ? [user.id] : [user.id, from];
    let code = null;
    // Được tự xử lý chỉ khi dùng vai trò của chính mình: người lập nhận ủy quyền thì không tự qua bước được.
    const self = selfAllowed(type, step)
      ? from !== null && creatorIds.includes(user.id)
      : people.some((p) => creatorIds.includes(p));
    if (division && !global && !divisions.includes(division)) code = 'FORBIDDEN_SCOPE';
    else if (self) code = 'SELF_APPROVAL';
    else if (!step.allowRepeat && flow.slice(0, index).some((s) => people.includes(s.actorId) || people.includes(s.onBehalfOf))) code = 'ALREADY_APPROVED';
    else if (limit !== undefined && limit !== null && amount > limit) code = 'OVER_LIMIT';
    if (!code) return { code: null, onBehalfOf: from };
    first = first || code;
  }
  return deny(first || 'FORBIDDEN_ROLE');
}

// Người được chỉ định trong luồng, hoặc người nhận ủy quyền của họ, được xem hồ sơ dù khác Phòng ban.
const namedIds = (user) => [user.id, ...(user.delegations || []).map((d) => d.fromUserId)];
const isNamed = (flow, user) => Boolean(flow?.some((s) => namedOn(s).some((id) => namedIds(user).includes(id))));

// Trả về mã lỗi, hoặc null nếu người dùng được xử lý bước hiện tại.
function blockReason(flow, index, user, ctx) {
  return evaluate(flow, index, user, ctx).code;
}

const MESSAGES = {
  BAD_STATE: 'Hồ sơ không ở trạng thái chờ duyệt.',
  FORBIDDEN_ROLE: 'Bạn không có quyền duyệt ở bước hiện tại.',
  FORBIDDEN_SCOPE: 'Bạn không có quyền với Phòng ban này.',
  SELF_APPROVAL: 'Không được tự duyệt hồ sơ do chính mình lập hoặc sửa.',
  ALREADY_APPROVED: 'Bạn đã duyệt một bước trước của hồ sơ này.',
  OVER_LIMIT: 'Giá trị hồ sơ vượt hạn mức phê duyệt của bạn.',
  PENDING_EVIDENCE: 'Bước này đang chờ xác nhận bằng chứng ký ngoài hệ thống.',
  NO_EVIDENCE: 'Bước này không có bằng chứng nào đang chờ xác nhận.',
  EXTERNAL_OFF: 'Bước này không cho ghi nhận phê duyệt bên ngoài.',
  SAME_PERSON: 'Người ghi nhận không tự xác nhận. Cần một người khác.',
};

// Duyệt bước hiện tại: trả về flow mới, vị trí kế tiếp và cờ hoàn tất.
function advance(flow, index, userId, onBehalfOf = null, now = new Date()) {
  const signed = flow.map((s, i) => (i === index ? { ...s, actorId: userId, at: now.toISOString(), ...(onBehalfOf ? { onBehalfOf } : {}) } : s));
  const next = stamp(signed, index + 1, now);
  return { flow: next, stepIndex: index + 1, done: index + 1 >= next.length };
}

// Trả về một bước trước: bỏ kết quả từ bước đó trở đi để duyệt lại, người đã duyệt được duyệt lại.
function sendBack(flow, to, now = new Date()) {
  const cleared = flow.map((s, i) => {
    if (i < to) return s;
    const { actorId, at, onBehalfOf, external, dueAt, ...rest } = s;
    return rest;
  });
  return stamp(cleared, to, now);
}

// Vị trí bước nhận khi trả lại; null là người lập. chosen: người duyệt chọn, chỉ dùng khi bước không đặt sẵn.
function returnTarget(flow, index, chosen = null) {
  const fixed = flow[index].returnTo;
  if (!fixed) return chosen;
  const at = flow.findIndex((s) => s.id === fixed);
  // Bước đặt sẵn không chạy trong hồ sơ này (theo điều kiện) thì về người lập.
  return at >= 0 && at < index ? at : null;
}

// phase 'record' hoặc 'confirm'. Trả về mã lỗi, hoặc null nếu người dùng được làm.
function externalBlock(flow, index, user, { creatorIds, division, phase }) {
  const step = flow && flow[index];
  if (!step) return 'BAD_STATE';
  if (!step.externalRole) return 'EXTERNAL_OFF';
  if (user.isSystem || !user.roles.includes(step.externalRole)) return 'FORBIDDEN_ROLE';
  const global = (user.globalRoles || DEFAULT_GLOBAL_ROLES).includes(step.externalRole);
  if (division && !global && !user.divisions.includes(division)) return 'FORBIDDEN_SCOPE';
  if (!step.allowSelf && creatorIds.includes(user.id)) return 'SELF_APPROVAL';
  if (phase === 'record') return step.external ? 'PENDING_EVIDENCE' : null;
  if (!step.external) return 'NO_EVIDENCE';
  return step.external.recordedBy === user.id ? 'SAME_PERSON' : null;
}

// data null: bỏ bằng chứng đã ghi.
const setExternal = (flow, index, data) => flow.map((s, i) => {
  if (i !== index) return s;
  const { external, ...rest } = s;
  return data ? { ...rest, external: data } : rest;
});

// Người xác nhận hoàn tất bước; người ký chỉ nằm trong bằng chứng, không bị ghi là đã bấm duyệt.
function confirmExternal(flow, index, userId, now = new Date()) {
  const external = { ...flow[index].external, confirmedBy: userId, confirmedAt: now.toISOString() };
  return advance(setExternal(flow, index, external), index, userId, null, now);
}

const externalNote = (e) => `Ký ngoài hệ thống. Người ký: ${e.signer}, ngày ${e.signedDate}${e.documentNo ? `, số ${e.documentNo}` : ''}. Lý do: ${e.reason}`;

module.exports = {
  EXTERNAL_TYPES, confirmExternal, externalBlock, externalNote, setExternal, APPROVER_ROLES, DEFAULT_SLA_DAYS, MESSAGES, REVIEW_TYPES, FAIL_MODES, failAllowed, permType, SCOPED_TYPES, SCOPE_TYPES, STEP_KINDS,
  REVIEW_PARTS, adjustStep, isNamed, namedIds, namedOn, addWorkingDays, advance, blockReason, buildFlow, defaultSteps, evaluate, pickTemplate, planOptions, returnTarget, selfAllowed, sendBack, stamp, validateSteps, withKinds,
};
