-- Khối (nhãn nhóm) và Phòng ban của người dùng; mã chi phí theo Phòng ban.
ALTER TABLE divisions ADD COLUMN group_name text;

ALTER TABLE users
  ADD COLUMN department text REFERENCES divisions(code),
  ADD COLUMN employee_code text;
CREATE UNIQUE INDEX users_employee_code_key ON users (lower(employee_code));

CREATE TABLE division_cost_codes (
  division text NOT NULL REFERENCES divisions(code) ON DELETE CASCADE,
  cost_code text NOT NULL REFERENCES cost_codes(code) ON DELETE CASCADE,
  PRIMARY KEY (division, cost_code)
);
