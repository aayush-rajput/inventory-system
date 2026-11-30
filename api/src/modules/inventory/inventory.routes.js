const express = require('express');
const { z } = require('zod');
const { query, withTransaction } = require('../../db');
const cache = require('../../cache');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN, MANAGER } = require('../../middleware/auth');
const { pagination, pageMeta, audit } = require('../../utils/helpers');
const { notFound, conflict } = require('../../utils/errors');

const router = express.Router();
router.use(authenticate);

router.get('/', validate({ query: z.object(pagination) }), async (req, res) => {
  const { page, limit } = req.valid.query;
  const total = (await query('SELECT COUNT(*) AS n FROM inventory')).rows[0].n;
  const { rows } = await query(
    `SELECT p.id AS product_id, p.sku, p.name, i.quantity, p.reorder_level
       FROM inventory i JOIN products p ON p.id = i.product_id
      ORDER BY p.id LIMIT $1 OFFSET $2`,
    [limit, (page - 1) * limit]
  );
  res.json({ data: rows, meta: pageMeta(page, limit, total) });
});

// NOTE: must be declared before '/:productId/...' routes
router.get('/low-stock', async (_req, res) => {
  const { rows } = await query(
    `SELECT p.id AS product_id, p.sku, p.name, i.quantity, p.reorder_level
       FROM inventory i JOIN products p ON p.id = i.product_id
      WHERE p.is_active AND i.quantity <= p.reorder_level
      ORDER BY i.quantity ASC`
  );
  res.json({ data: rows });
});

router.get(
  '/:productId/movements',
  validate({
    params: z.object({ productId: z.coerce.number().int().positive() }),
    query: z.object(pagination),
  }),
  async (req, res) => {
    const { productId } = req.valid.params;
    const { page, limit } = req.valid.query;
    const total = (
      await query('SELECT COUNT(*) AS n FROM stock_movements WHERE product_id = $1', [productId])
    ).rows[0].n;
    const { rows } = await query(
      `SELECT id, change, reason, reference_type, reference_id, created_by, created_at
         FROM stock_movements WHERE product_id = $1
        ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [productId, limit, (page - 1) * limit]
    );
    res.json({ data: rows, meta: pageMeta(page, limit, total) });
  }
);

// Manual correction (damaged goods, stock-take...). change may be negative.
router.post(
  '/adjust',
  authorize(ADMIN, MANAGER),
  validate({
    body: z.object({
      productId: z.number().int().positive(),
      change: z.number().int().refine((n) => n !== 0, 'change must not be 0'),
      reason: z.string().min(3).max(200),
    }),
  }),
  async (req, res) => {
    const { productId, change, reason } = req.valid.body;
    const result = await withTransaction(async (c) => {
      const { rows } = await c.query(
        'SELECT quantity FROM inventory WHERE product_id = $1 FOR UPDATE',
        [productId]
      );
      if (!rows[0]) throw notFound('Product not found');
      if (rows[0].quantity + change < 0) {
        throw conflict('Adjustment would make stock negative', {
          available: rows[0].quantity,
          change,
        }, 'INSUFFICIENT_STOCK');
      }
      const updated = await c.query(
        `UPDATE inventory SET quantity = quantity + $1, updated_at = now()
          WHERE product_id = $2 RETURNING quantity`,
        [change, productId]
      );
      await c.query(
        `INSERT INTO stock_movements (product_id, change, reason, created_by)
         VALUES ($1,$2,$3,$4)`,
        [productId, change, `adjustment: ${reason}`, req.user.id]
      );
      await audit(c, req.user.id, 'inventory.adjust', 'product', productId, { change, reason });
      return updated.rows[0].quantity;
    });
    await cache.delByPrefix('products:');
    res.json({ productId, quantity: result });
  }
);

module.exports = router;
