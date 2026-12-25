-- Số tiền ngân sách (amount) luôn là VND; lưu thêm nguyên tệ và tỷ giá tại thời điểm lập.
CREATE TABLE currencies (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name text NOT NULL,
  rate numeric(18,6) NOT NULL CHECK (rate > 0),
  active boolean NOT NULL DEFAULT true
);
INSERT INTO currencies (code, name, rate) VALUES ('VND', 'Việt Nam đồng', 1);

ALTER TABLE budget_lines
  ADD COLUMN currency text NOT NULL DEFAULT 'VND' REFERENCES currencies(code),
  ADD COLUMN fx_rate numeric(18,6) NOT NULL DEFAULT 1,
  ADD COLUMN original_amount numeric(20,2);
UPDATE budget_lines SET original_amount = amount;
ALTER TABLE budget_lines ALTER COLUMN original_amount SET NOT NULL;

CREATE TABLE feedback (
  id serial PRIMARY KEY,
  title text NOT NULL,
  description text NOT NULL,
  page text,
  severity text NOT NULL DEFAULT 'NORMAL' CHECK (severity IN ('LOW','NORMAL','HIGH')),
  status text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','IN_PROGRESS','RESOLVED','CLOSED')),
  admin_note text,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Ảnh lưu trong DB cho tới khi Backend nối kho tệp RustFS.
CREATE TABLE feedback_images (
  id serial PRIMARY KEY,
  feedback_id int NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  mime text NOT NULL,
  data bytea NOT NULL
);

CREATE TABLE announcements (
  id serial PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,
  level text NOT NULL DEFAULT 'INFO' CHECK (level IN ('INFO','WARNING')),
  active boolean NOT NULL DEFAULT true,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
