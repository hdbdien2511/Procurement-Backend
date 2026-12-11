CREATE TABLE workflows (
  entity_type text PRIMARY KEY CHECK (entity_type IN ('budget_plan','budget_adjustment','supplier')),
  steps jsonb NOT NULL,
  updated_by int REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE budget_plans ADD COLUMN flow jsonb, ADD COLUMN step_index int NOT NULL DEFAULT 0;
ALTER TABLE suppliers ADD COLUMN flow jsonb, ADD COLUMN step_index int NOT NULL DEFAULT 0;
ALTER TABLE budget_adjustments ADD COLUMN flow jsonb, ADD COLUMN step_index int NOT NULL DEFAULT 0;

-- Hồ sơ đang chờ duyệt chuyển sang trạng thái PENDING với luồng cũ.
ALTER TABLE budget_plans DROP CONSTRAINT budget_plans_status_check;
UPDATE budget_plans SET
  flow = '[{"id":"s1","name":"Trưởng đơn vị duyệt","role":"BUDGET_OWNER"},{"id":"s2","name":"FAD ngân sách duyệt","role":"FAD_BUDGET"}]',
  step_index = CASE WHEN status = 'PENDING_FAD' THEN 1 ELSE 0 END,
  status = 'PENDING'
WHERE status IN ('PENDING_OWNER','PENDING_FAD');
ALTER TABLE budget_plans ADD CONSTRAINT budget_plans_status_check
  CHECK (status IN ('DRAFT','PENDING','ACTIVE','RETURNED'));

UPDATE budget_adjustments SET flow = '[{"id":"s1","name":"FAD ngân sách duyệt","role":"FAD_BUDGET"}]'
WHERE status = 'PENDING';

-- Ngưỡng 20000000 là mặc định của ADHOC_SUPPLIER_THRESHOLD (chờ Q-05).
ALTER TABLE suppliers DROP CONSTRAINT suppliers_status_check;
UPDATE suppliers SET
  flow = CASE WHEN status = 'PENDING_APPROVER' OR (approval_type = 'AD_HOC' AND linked_value > 20000000)
    THEN '[{"id":"s1","name":"BMS thẩm định","role":"BMS_MANAGER"},{"id":"s2","name":"Người phê duyệt","role":"APPROVER"}]'::jsonb
    ELSE '[{"id":"s1","name":"BMS thẩm định","role":"BMS_MANAGER"}]'::jsonb END,
  step_index = CASE WHEN status = 'PENDING_APPROVER' THEN 1 ELSE 0 END,
  status = 'PENDING'
WHERE status IN ('PENDING_BMS','PENDING_APPROVER');
ALTER TABLE suppliers ALTER COLUMN status SET DEFAULT 'PENDING';
ALTER TABLE suppliers ADD CONSTRAINT suppliers_status_check CHECK (status IN ('PENDING','APPROVED','REJECTED'));
