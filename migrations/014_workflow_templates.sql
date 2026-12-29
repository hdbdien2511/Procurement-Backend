-- Mẫu luồng duyệt theo phạm vi (mặc định, Khối, Phòng ban) và nhóm thẩm định chuyên môn của mã chi phí.
ALTER TABLE workflows
  ADD COLUMN scope_type text NOT NULL DEFAULT 'DEFAULT' CHECK (scope_type IN ('DEFAULT','GROUP','DIVISION')),
  ADD COLUMN scope_value text NOT NULL DEFAULT '';
ALTER TABLE workflows DROP CONSTRAINT workflows_pkey;
ALTER TABLE workflows ADD PRIMARY KEY (entity_type, scope_type, scope_value);
ALTER TABLE workflows ADD CONSTRAINT workflows_scope_check CHECK ((scope_type = 'DEFAULT') = (scope_value = ''));

ALTER TABLE cost_codes ADD COLUMN consult_group text;
CREATE OR REPLACE VIEW public_cost_codes AS
  SELECT code, name, expense_type, budget_level, active, consult_group FROM cost_codes;
