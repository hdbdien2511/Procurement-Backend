-- Phần rà soát của tờ trình, hợp đồng, phụ lục chuyển thành bước cấu hình được của luồng.
ALTER TABLE review_parts ADD COLUMN role_code text, ADD COLUMN sla_hours int;

-- Luồng đã lưu: đánh dấu bước Kiểm soát đang dùng vai trò rà soát; chưa có thì thêm vào đầu, để giữ nguyên cách chạy cũ.
DO $$
DECLARE
  w record;
  p record;
  v_steps jsonb;
  v_at int;
  v_days int;
BEGIN
  FOR w IN SELECT entity_type, scope_type, scope_value, steps FROM workflows WHERE entity_type IN ('to_trinh','hop_dong','phu_luc') LOOP
    v_steps := w.steps;
    v_days := CASE w.entity_type WHEN 'to_trinh' THEN 2 WHEN 'hop_dong' THEN 5 ELSE 3 END;
    FOR p IN SELECT * FROM (VALUES
      ('LEGAL', 'LEGAL_REVIEWER', 'Rà soát Pháp chế'),
      ('FINANCE', CASE WHEN w.entity_type = 'to_trinh' THEN 'FAD_CHECKER_1' ELSE 'FAD_ACCOUNTANT' END, 'Rà soát Tài chính')
    ) AS v(part, role, name) LOOP
      CONTINUE WHEN p.part = 'LEGAL' AND w.entity_type = 'to_trinh';
      SELECT (t.o - 1)::int INTO v_at FROM jsonb_array_elements(v_steps) WITH ORDINALITY AS t(e, o)
        WHERE t.e->>'role' = p.role AND t.e->>'kind' = 'CONTROL' ORDER BY t.o LIMIT 1;
      IF v_at IS NULL THEN
        v_steps := jsonb_build_array(jsonb_build_object(
          'id', 'r-' || lower(p.part), 'name', p.name, 'role', p.role, 'part', p.part, 'kind', 'CONTROL', 'minAmount', NULL, 'slaDays', v_days
        )) || v_steps;
      ELSE
        v_steps := jsonb_set(v_steps, ARRAY[v_at::text],
          ((v_steps->v_at) - 'maxAmount' - 'externalRole' - 'optional' - 'onFail') || jsonb_build_object('part', p.part, 'minAmount', NULL));
      END IF;
    END LOOP;
    -- Bước rà soát đứng đầu.
    SELECT COALESCE(jsonb_agg(t.e ORDER BY (t.e ? 'part') DESC, t.o), '[]'::jsonb) INTO v_steps
      FROM jsonb_array_elements(v_steps) WITH ORDINALITY AS t(e, o);
    UPDATE workflows SET steps = v_steps
      WHERE entity_type = w.entity_type AND scope_type = w.scope_type AND scope_value = w.scope_value;
  END LOOP;
END $$;
