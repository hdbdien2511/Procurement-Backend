-- Theo dõi hợp đồng: hiệu lực, bảo lãnh, đợt thanh toán. Hợp đồng ký qua cổng lấy từ view, số liệu sau ký khai ở đây.
CREATE VIEW public_review_contracts AS
  SELECT k.id, k.code, k.title, k.doc_type, k.status, k.division, k.supplier_name, k.amount, k.currency, k.signed_amount,
         k.signed_date, k.document_no, k.round, k.source_case_id, k.created_at, k.confirmed_at, k.updated_at,
         EXISTS (SELECT 1 FROM review_parts p WHERE p.case_id = k.id AND p.status IN ('CHO_NHAN','DANG_XEM') AND p.due_at < now()) AS overdue
  FROM review_cases k
  WHERE k.doc_type IN ('HOP_DONG','PHU_LUC') AND k.status NOT IN ('DA_HUY','DA_GOP');

CREATE TABLE contract_records (
  id serial PRIMARY KEY,
  case_id int UNIQUE REFERENCES review_cases(id),
  number text NOT NULL UNIQUE,
  title text NOT NULL,
  parent_id int REFERENCES contract_records(id),
  supplier_name text NOT NULL,
  division text REFERENCES divisions(code),
  owner_name text,
  amount numeric(20,2) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL CHECK (currency IN ('VND','USD','HKD')),
  signed_date date,
  start_date date,
  end_date date,
  auto_renew boolean NOT NULL DEFAULT false,
  notice_days int NOT NULL DEFAULT 0 CHECK (notice_days >= 0),
  guarantee_amount numeric(20,2) CHECK (guarantee_amount >= 0),
  guarantee_expiry date,
  warranty_end date,
  state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','CLOSED','TERMINATED')),
  note text,
  updated_by int NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contract_milestones (
  id serial PRIMARY KEY,
  record_id int NOT NULL REFERENCES contract_records(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('TAM_UNG','THANH_TOAN','GIU_LAI')),
  title text NOT NULL,
  due_date date NOT NULL,
  amount numeric(20,2) NOT NULL CHECK (amount >= 0),
  accepted_on date,
  paid_on date,
  paid_amount numeric(20,2) CHECK (paid_amount >= 0)
);
CREATE INDEX contract_milestones_record ON contract_milestones (record_id);
