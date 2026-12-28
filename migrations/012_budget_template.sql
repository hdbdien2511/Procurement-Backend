-- Nạp ngân sách theo mẫu: nhóm ngân sách của mã L8, số tiền 12 tháng, cột bổ sung.
ALTER TABLE cost_codes ADD COLUMN budget_level text;

ALTER TABLE budget_lines
  ADD COLUMN monthly numeric(20,2)[] CHECK (monthly IS NULL OR cardinality(monthly) = 12),
  ADD COLUMN attributes jsonb NOT NULL DEFAULT '{}';
