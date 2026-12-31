// Hồ sơ đang chạy, cho màn hình giám sát luồng. Không trả tiêu đề vì quyền xem tính theo từng hồ sơ.
const TYPE = { TO_TRINH: 'to_trinh', HOP_DONG: 'hop_dong', PHU_LUC: 'phu_luc' };

async function runningFlows(c) {
  const r = await c.query(
    `SELECT k.id, k.code, k.doc_type AS "docType", k.division, k.status, k.flow, k.step_index AS "stepIndex", k.created_at AS since,
            (SELECT min(p.due_at) FROM review_parts p WHERE p.case_id = k.id AND p.status IN ('CHO_NHAN','DANG_XEM')
               AND k.status IN ('MOI_NHAN','DANG_REVIEW')) AS "dueAt"
     FROM review_cases k
     WHERE k.status IN ('MOI_NHAN','DANG_REVIEW','CHO_BO_SUNG','CHO_CHOT','CHO_VENDOR','DAT_YEU_CAU','CHO_DUYET')`,
  );
  return r.rows.map((k) => ({ ...k, type: TYPE[k.docType] || 'to_trinh' }));
}

module.exports = { runningFlows };
