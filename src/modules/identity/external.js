// Tài khoản nhà cung cấp là người ngoài công ty: không được xem dữ liệu nội bộ.
const isExternal = (user) => user.roles.length > 0 && user.roles.every((r) => r === 'SUPPLIER_USER');

module.exports = { isExternal };
