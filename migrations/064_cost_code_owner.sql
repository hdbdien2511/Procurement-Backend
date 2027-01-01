-- Mỗi mã chi phí có nhiều nhất một đơn vị quản lý: một Khối hoặc một Phòng ban. Trống là mã dùng chung.
-- Thay cho danh sách mã khai ở từng Phòng ban (division_cost_codes, giữ lại để đối chiếu, không đọc nữa).
ALTER TABLE cost_codes
  ADD COLUMN owner_group text REFERENCES division_groups(name) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN owner_division text REFERENCES divisions(code) ON DELETE SET NULL,
  ADD CONSTRAINT cost_codes_one_owner CHECK (owner_group IS NULL OR owner_division IS NULL);

-- Mã chỉ một Phòng ban khai: giao cho Phòng ban đó.
UPDATE cost_codes SET owner_division = x.division
  FROM (SELECT cost_code, min(division) AS division FROM division_cost_codes GROUP BY cost_code HAVING count(*) = 1) x
  WHERE cost_codes.code = x.cost_code;

-- Mã nhiều Phòng ban cùng một Khối khai: giao cho Khối. Mã nằm ở nhiều Khối thì để dùng chung, gán lại trên màn Danh mục.
UPDATE cost_codes SET owner_group = x.group_name
  FROM (
    SELECT dc.cost_code, min(d.group_name) AS group_name
    FROM division_cost_codes dc JOIN divisions d ON d.code = dc.division
    GROUP BY dc.cost_code
    HAVING count(*) > 1 AND count(d.group_name) = count(*) AND count(DISTINCT d.group_name) = 1
  ) x
  WHERE cost_codes.code = x.cost_code;
