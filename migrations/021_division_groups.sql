-- Khối được khai riêng (trước đây chỉ là nhãn gõ tay trên Phòng ban).
CREATE TABLE division_groups (
  name text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO division_groups (name)
  SELECT DISTINCT group_name FROM divisions WHERE group_name IS NOT NULL;
