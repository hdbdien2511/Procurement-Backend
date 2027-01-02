-- Danh mục Main Item. cost_codes.budget_level giữ tên Main Item hiện tại của mã (một mã một Main Item).
CREATE TABLE main_items (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  sort_order int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Nhật ký chuyển mã giữa các Main Item. Giữ tên tại thời điểm chuyển, không ràng buộc để xóa mã, đổi tên vẫn còn.
CREATE TABLE main_item_moves (
  id bigserial PRIMARY KEY,
  cost_code text NOT NULL,
  from_item text,
  to_item text,
  moved_by int,
  moved_at timestamptz NOT NULL DEFAULT now()
);

UPDATE cost_codes SET budget_level = NULL WHERE btrim(budget_level) = '';

INSERT INTO main_items (name, sort_order)
  SELECT budget_level, row_number() OVER (ORDER BY budget_level)
  FROM (SELECT DISTINCT budget_level FROM cost_codes WHERE budget_level IS NOT NULL) x;

-- Tên mới ghi thẳng vào mã (nạp ngân sách từ file, seed, bản ứng dụng cũ) được thêm vào danh mục.
CREATE FUNCTION ensure_main_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF btrim(NEW.budget_level) = '' THEN
    NEW.budget_level := NULL;
  ELSIF NEW.budget_level IS NOT NULL AND NOT EXISTS (SELECT 1 FROM main_items WHERE name = NEW.budget_level) THEN
    INSERT INTO main_items (name, sort_order)
      VALUES (NEW.budget_level, (SELECT COALESCE(max(sort_order), 0) + 1 FROM main_items))
      ON CONFLICT (name) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER cost_codes_main_item BEFORE INSERT OR UPDATE OF budget_level ON cost_codes
  FOR EACH ROW EXECUTE FUNCTION ensure_main_item();

-- Đổi tên Main Item thì mã đi theo.
ALTER TABLE cost_codes ADD CONSTRAINT cost_codes_main_item_fk
  FOREIGN KEY (budget_level) REFERENCES main_items(name) ON UPDATE CASCADE;

CREATE VIEW public_main_items AS SELECT name, sort_order, active FROM main_items;
