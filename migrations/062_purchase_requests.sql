-- Yêu cầu mua sắm từ dòng ngân sách đang hiệu lực (M3, đợt 1): giữ chỗ và chọn đường đi theo ngưỡng.
CREATE TABLE purchase_settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- Từ mức này (VND, đã gồm VAT) phải có tờ trình và 03 báo giá.
  proposal_threshold numeric(20,2) NOT NULL DEFAULT 10000000 CHECK (proposal_threshold > 0),
  -- Mã chi phí định kỳ (điện, nước...) thanh toán không cần tờ trình.
  recurring_codes text[] NOT NULL DEFAULT '{}',
  updated_by int REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO purchase_settings (id) VALUES (1);

CREATE TABLE purchase_requests (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  line_id int NOT NULL REFERENCES budget_lines(id),
  division text NOT NULL REFERENCES divisions(code),
  year int NOT NULL,
  cost_code text NOT NULL,
  title text NOT NULL,
  description text,
  amount numeric(20,2) NOT NULL CHECK (amount > 0),
  needed_date date,
  route text NOT NULL CHECK (route IN ('DIRECT','PROPOSAL','CONTRACT')),
  threshold numeric(20,2) NOT NULL,
  contract_id int REFERENCES contract_records(id),
  contract_number text,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CANCELLED')),
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_by int REFERENCES users(id),
  cancelled_at timestamptz,
  cancel_reason text
);
CREATE INDEX purchase_requests_division ON purchase_requests (division, id);
CREATE INDEX purchase_requests_line ON purchase_requests (line_id) WHERE status = 'OPEN';

-- Hợp đồng đang theo dõi, để module purchasing chọn khi chi theo hợp đồng.
CREATE VIEW public_contracts AS
  SELECT id, number, title, supplier_name, division, auto_renew, end_date FROM contract_records WHERE state = 'ACTIVE';
