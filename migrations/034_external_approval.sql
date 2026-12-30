-- Bỏ nút đính bản ký cho cả luồng: ký ngoài hệ thống ghi nhận theo từng bước (externalRole).
UPDATE workflows w SET
  options = jsonb_set(w.options, '{approval}', '"SYSTEM"'),
  steps = CASE WHEN EXISTS (
    SELECT 1 FROM jsonb_array_elements(w.steps) s
    WHERE s->>'kind' = 'APPROVE' AND s->>'minAmount' IS NULL AND s->>'maxAmount' IS NULL
      AND coalesce(s->>'onlyNew', 'false') = 'false' AND s->>'consultGroup' IS NULL AND coalesce(s->>'optional', 'false') = 'false'
  ) THEN w.steps ELSE jsonb_set(w.steps, ARRAY[(jsonb_array_length(w.steps) - 1)::text],
    ((w.steps->-1) - 'maxAmount' - 'onlyNew' - 'consultGroup' - 'optional') || '{"kind":"APPROVE","minAmount":null}') END
WHERE w.options->>'approval' = 'SIGNED' AND jsonb_array_length(w.steps) > 0;

ALTER TABLE approvals DROP CONSTRAINT approvals_decision_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_decision_check
  CHECK (decision IN ('APPROVE','RETURN','REJECT','CANCEL','EXTERNAL_RECORD','EXTERNAL_CONFIRM','EXTERNAL_REJECT'));
