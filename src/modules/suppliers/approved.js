const { E7_SUPPLIER_MESSAGE, HttpError } = require('../../shared/http');

async function assertSupplierApproved(c, supplierId) {
  const r = await c.query('SELECT status FROM suppliers WHERE id = $1', [supplierId]);
  if (!r.rows[0] || r.rows[0].status !== 'APPROVED') {
    throw new HttpError(422, 'SUPPLIER_NOT_APPROVED', E7_SUPPLIER_MESSAGE);
  }
}

module.exports = { assertSupplierApproved };
