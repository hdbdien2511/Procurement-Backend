-- baseline: số FAD đã chỉnh sau phát hành, thay forecast làm mốc so sánh. removed_notes: lý do bỏ mã, {mã: lý do}.
ALTER TABLE budget_plans ADD COLUMN baseline jsonb;
ALTER TABLE budget_plans ADD COLUMN removed_notes jsonb NOT NULL DEFAULT '{}';
