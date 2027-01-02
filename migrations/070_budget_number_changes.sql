-- Lịch sử thay đổi số ngân sách: ai, vai trò, bước, vòng, số cũ, số mới, lý do. Chỉ ghi thêm.
-- Dòng được nhận theo (năm, Phòng ban, mã chi phí, BAU/NEW, item) vì budget_lines bị ghi lại mỗi lần lưu.
-- plan_id không có khóa ngoại: xóa phiếu nháp không được xóa hay chặn lịch sử.
CREATE TABLE budget_number_changes (
  id bigserial PRIMARY KEY,
  year int NOT NULL,
  division text NOT NULL,
  plan_id int,
  cost_code text NOT NULL,
  expense_type text NOT NULL DEFAULT 'BAU',
  item text NOT NULL DEFAULT '',
  field text NOT NULL DEFAULT 'amount',
  actor_id int NOT NULL REFERENCES users(id),
  role text,
  step int CHECK (step BETWEEN 1 AND 11),
  round int NOT NULL DEFAULT 1,
  old_value jsonb,
  new_value jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX budget_number_changes_line ON budget_number_changes (year, division, cost_code);

CREATE FUNCTION budget_number_changes_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'budget_number_changes chỉ được ghi thêm, không sửa, không xóa';
END;
$$;

CREATE TRIGGER budget_number_changes_keep BEFORE UPDATE OR DELETE ON budget_number_changes
  FOR EACH ROW EXECUTE FUNCTION budget_number_changes_append_only();
CREATE TRIGGER budget_number_changes_keep_all BEFORE TRUNCATE ON budget_number_changes
  FOR EACH STATEMENT EXECUTE FUNCTION budget_number_changes_append_only();
