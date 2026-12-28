-- Danh mục NCC theo Phòng ban và phần điểm FAD (cấp 2) trong đánh giá NCC.

CREATE TABLE supplier_divisions (
  id serial PRIMARY KEY,
  supplier_id int NOT NULL REFERENCES suppliers(id),
  division text NOT NULL REFERENCES divisions(code),
  category text,
  service_type text,
  code_l9 text,
  service_detail text NOT NULL,
  frequency text,
  cooperation text,
  note text,
  created_by int NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by int REFERENCES users(id),
  updated_at timestamptz,
  UNIQUE (division, supplier_id, service_detail)
);

ALTER TABLE supplier_evaluations
  ADD COLUMN fad_document int CHECK (fad_document BETWEEN 1 AND 10),
  ADD COLUMN fad_credit int CHECK (fad_credit BETWEEN 1 AND 10),
  ADD COLUMN fad_note text,
  ADD COLUMN fad_by int REFERENCES users(id),
  ADD COLUMN fad_at timestamptz;

INSERT INTO role_permissions (role_code, permission_code)
SELECT r, p FROM (VALUES
  ('supplier_list.view', ARRAY['REQUESTER','BUDGET_OWNER','BMS_OFFICER','BMS_MANAGER','FAD_BUDGET','FAD_ACCOUNTANT','APPROVER','EXECUTIVE','INTERNAL_AUDITOR']),
  ('supplier_list.manage', ARRAY['REQUESTER','BUDGET_OWNER','FAD_BUDGET']),
  ('supplier_eval.fad', ARRAY['FAD_BUDGET','FAD_ACCOUNTANT'])
) AS m(p, roles) CROSS JOIN LATERAL unnest(m.roles) AS r
ON CONFLICT DO NOTHING;
