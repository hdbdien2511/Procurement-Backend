// Đọc vai trò, hạn mức, ủy quyền từ DB rồi tính quyền hiệu lực. Gọi mỗi request nên đổi quyền có hiệu lực ngay.
const { buildAccess } = require('./permissions');

const ROLE_JSON = `json_build_object(
  'code', r.code, 'readAll', r.read_all, 'writeAll', r.write_all,
  'permissions', COALESCE((SELECT array_agg(permission_code) FROM role_permissions WHERE role_code = r.code), '{}'),
  'limits', COALESCE((SELECT json_object_agg(entity_type, max_amount::float8) FROM approval_limits WHERE role_code = r.code), '{}'::json))`;

async function loadAccess(c, userId) {
  const own = await c.query(
    `SELECT ${ROLE_JSON} AS role FROM user_roles ur JOIN roles r ON r.code = ur.role_code
     WHERE ur.user_id = $1 AND r.active`,
    [userId],
  );
  // Ủy quyền chỉ còn giá trị khi người ủy quyền vẫn hoạt động và vẫn giữ vai trò đó.
  const got = await c.query(
    `SELECT d.from_user AS "fromUserId", ${ROLE_JSON} AS role,
            COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = d.from_user), '{}') AS divisions
     FROM delegations d
     JOIN users f ON f.id = d.from_user AND f.active
     JOIN user_roles ur ON ur.user_id = d.from_user AND ur.role_code = d.role_code
     JOIN roles r ON r.code = d.role_code AND r.active
     WHERE d.to_user = $1 AND d.revoked_at IS NULL AND now() >= d.starts_at AND now() < d.ends_at`,
    [userId],
  );
  return buildAccess(own.rows.map((x) => x.role), got.rows);
}

module.exports = { loadAccess };
