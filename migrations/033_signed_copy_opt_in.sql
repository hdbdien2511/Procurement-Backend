-- Đính bản ký không còn là mặc định của bất kỳ luồng nào; ADMIN bật lại theo từng loại, từng phạm vi.
-- Phiếu đã gửi trước đây giữ cách phê duyệt bằng bản ký.
UPDATE budget_plans SET options = '{"approval":"SIGNED"}' WHERE options IS NULL AND status NOT IN ('DRAFT','RETURNED');

UPDATE workflows SET options = jsonb_set(options, '{approval}', '"SYSTEM"') WHERE options->>'approval' = 'SIGNED';

-- Duyệt trên hệ thống cần một bước Phê duyệt không điều kiện: mẫu chưa có thì bước cuối thành bước đó.
UPDATE workflows w SET steps = jsonb_set(
  w.steps,
  ARRAY[(jsonb_array_length(w.steps) - 1)::text],
  ((w.steps->-1) - 'maxAmount' - 'onlyNew' - 'consultGroup' - 'optional') || '{"kind":"APPROVE","minAmount":null}'
)
WHERE w.entity_type IN ('budget_plan','to_trinh','hop_dong','phu_luc')
  AND jsonb_array_length(w.steps) > 0
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(w.steps) s
    WHERE s->>'kind' = 'APPROVE' AND s->>'minAmount' IS NULL AND s->>'maxAmount' IS NULL
      AND coalesce(s->>'onlyNew', 'false') = 'false' AND s->>'consultGroup' IS NULL AND coalesce(s->>'optional', 'false') = 'false'
  );
