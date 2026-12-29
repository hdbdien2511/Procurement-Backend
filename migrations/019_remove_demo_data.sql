-- Chủ dự án yêu cầu (2026-12-29): bỏ 5 tài khoản giả và hai Phòng ban giả IT, KD.
-- Cái nào đã phát sinh dữ liệu thì chỉ khóa, ngừng dùng để giữ truy vết (BR-12).
DO $$
DECLARE
  u record;
  d text;
BEGIN
  FOR u IN SELECT id FROM users WHERE username IN ('req_it','req_kd','owner_it','owner_kd','fad_budget') LOOP
    BEGIN
      IF EXISTS (SELECT 1 FROM audit_log WHERE actor_id = u.id) THEN
        RAISE foreign_key_violation;
      END IF;
      DELETE FROM users WHERE id = u.id;
    EXCEPTION WHEN foreign_key_violation THEN
      UPDATE users SET active = false WHERE id = u.id;
    END;
  END LOOP;

  FOREACH d IN ARRAY ARRAY['IT','KD'] LOOP
    DELETE FROM user_scopes WHERE division = d;
    UPDATE users SET department = NULL WHERE department = d;
    BEGIN
      DELETE FROM divisions WHERE code = d;
    EXCEPTION WHEN foreign_key_violation THEN
      UPDATE divisions SET active = false WHERE code = d;
    END;
  END LOOP;
END $$;
