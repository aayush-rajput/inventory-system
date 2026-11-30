const express = require('express');
const { z } = require('zod');
const { query, withTransaction } = require('../../db');
const cache = require('../../cache');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN, MANAGER } = require('../../middleware/auth');
const { idParam, pagination, pageMeta, audit } = require('../../utils/helpers');
const { notFound, conflict, badRequest } = require('../../utils/errors');

const router = express.Router();
router.use(authenticate, authorize(ADMIN, MANAGER));

async function loadOrder(db, id) {
  const { rows } = await db.query('SELECT * FROM purchase_orders WHERE id = $1', [id]);
  if (!rows[0]) return null;
  const items = await db.query(
    `SELECT product_id, quantity, unit_cost_cents FROM purchase_order_items
      WHERE purchase_order_id = $1 ORDER BY id`,
    [id]
  );
  return { ...rows[0], items: items.rows };
}

router.get(
  '/',
  validate({
    query: z.object({
      status: z.enum(['ordered', 'received', 'cancelled']).optional(),
      ...pagination,
    }),
  }),
  async (req, res) => {
    const { status, page, limit } = req.valid.query;
    const params = [];
    let where = '';
    if (status) {
      params.push(status);
      where = 'WHERE status = $1';
    }
    const total = (await query(`SELECT COUNT(*) AS n FROM purchase_orders ${where}`, params)).rows[0].n;
    const { rows } = await query(
      `SELECT * FROM purchase_orders ${where} ORDER BY id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit]
    );
    res.json({ data: rows, meta: pageMeta(page, limit, total) });
  }
);

router.get('/:id', validate({ params: idParam }), async (req, res) => {
  const order = await loadOrder({ query }, req.valid.params.id);
  if (!order) throw notFound('Purchase order not found');
  res.json(order);
});

router.post(
  '/',
  validate({
    body: z.object({
      supplierId: z.number().int().positive(),
      items: z
        .array(
          z.object({
            productId: z.number().int().positive(),
            quantity: z.number().int().positive(),
            unitCostCents: z.number().int().min(0),
          })
        )
        .min(1)
        .max(100),
    }),
  }),
  async (req, res) => {
    const { supplierId, items } = req.valid.body;
    const order = await withTransaction(async (c) => {
      const supplier = await c.query('SELECT 1 FROM suppliers WHERE id = $1 AND is_active', [supplierId]);
      if (!supplier.rowCount) throw notFound('Supplier not found');

      const { rows } = await c.query(
        'INSERT INTO purchase_orders (supplier_id, created_by) VALUES ($1,$2) RETURNING id',
        [supplierId, req.user.id]
      );
      const id = rows[0].id;
      for (const it of items) {
        const p = await c.query('SELECT 1 FROM products WHERE id = $1', [it.productId]);
        if (!p.rowCount) throw badRequest(`Product ${it.productId} does not exist`);
        await c.query(
          `INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity, unit_cost_cents)
           VALUES ($1,$2,$3,$4)`,
          [id, it.productId, it.quantity, it.unitCostCents]
        );
      }
      await audit(c, req.user.id, 'purchase_order.create', 'purchase_order', id);
      return loadOrder(c, id);
    });
    res.status(201).json(order);
  }
);

/**
 * Receiving a purchase order adds its quantities to inventory.
 * The order row is locked (FOR UPDATE) so two people clicking "receive" at the same time
 * cannot add the stock twice: the second one waits, sees status='received', and gets a 409.
 */
router.post('/:id/receive', validate({ params: idParam }), async (req, res) => {
  const { id } = req.valid.params;
  const order = await withTransaction(async (c) => {
    const { rows } = await c.query('SELECT status FROM purchase_orders WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw notFound('Purchase order not found');
    if (rows[0].status !== 'ordered') {
      throw conflict(`Order is already ${rows[0].status}`, undefined, 'INVALID_STATE');
    }

    const items = await c.query(
      'SELECT product_id, quantity FROM purchase_order_items WHERE purchase_order_id = $1 ORDER BY product_id',
      [id]
    );
    for (const it of items.rows) {
      await c.query(
        `INSERT INTO inventory (product_id, quantity) VALUES ($1,$2)
         ON CONFLICT (product_id) DO UPDATE
           SET quantity = inventory.quantity + EXCLUDED.quantity, updated_at = now()`,
        [it.product_id, it.quantity]
      );
      await c.query(
        `INSERT INTO stock_movements (product_id, change, reason, reference_type, reference_id, created_by)
         VALUES ($1,$2,'purchase_receive','purchase_order',$3,$4)`,
        [it.product_id, it.quantity, id, req.user.id]
      );
    }
    await c.query(`UPDATE purchase_orders SET status = 'received', received_at = now() WHERE id = $1`, [id]);
    await audit(c, req.user.id, 'purchase_order.receive', 'purchase_order', id);
    return loadOrder(c, id);
  });
  await cache.delByPrefix('products:');
  res.json(order);
});

router.post('/:id/cancel', validate({ params: idParam }), async (req, res) => {
  const { id } = req.valid.params;
  const { rows } = await query(
    `UPDATE purchase_orders SET status = 'cancelled' WHERE id = $1 AND status = 'ordered' RETURNING id`,
    [id]
  );
  if (!rows[0]) {
    const exists = await query('SELECT status FROM purchase_orders WHERE id = $1', [id]);
    if (!exists.rows[0]) throw notFound('Purchase order not found');
    throw conflict(`Order is already ${exists.rows[0].status}`, undefined, 'INVALID_STATE');
  }
  await audit({ query }, req.user.id, 'purchase_order.cancel', 'purchase_order', id);
  res.json(await loadOrder({ query }, id));
});

module.exports = router;
