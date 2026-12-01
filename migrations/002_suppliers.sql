CREATE TABLE supplier_groups (
  id serial PRIMARY KEY,
  name text NOT NULL,
  parent_id int REFERENCES supplier_groups(id),
  UNIQUE (parent_id, name)
);

CREATE TABLE suppliers (
  id serial PRIMARY KEY,
  legal_name text NOT NULL,
  tax_code text NOT NULL UNIQUE,
  address text NOT NULL,
  bank_name text NOT NULL,
  bank_account text NOT NULL,
  group_id int NOT NULL REFERENCES supplier_groups(id),
  approval_type text NOT NULL CHECK (approval_type IN ('ANNUAL','AD_HOC')),
  linked_value numeric(20,2) CHECK (linked_value IS NULL OR linked_value > 0),
  adhoc_reason text,
  status text NOT NULL DEFAULT 'PENDING_BMS'
    CHECK (status IN ('PENDING_BMS','PENDING_APPROVER','APPROVED','REJECTED')),
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by int REFERENCES users(id),
  decided_at timestamptz,
  decision_comment text,
  CHECK (approval_type = 'ANNUAL' OR (linked_value IS NOT NULL AND adhoc_reason IS NOT NULL))
);
CREATE INDEX suppliers_status ON suppliers (status);
CREATE INDEX suppliers_group ON suppliers (group_id);
