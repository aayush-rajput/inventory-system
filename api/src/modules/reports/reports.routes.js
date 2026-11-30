const express = require('express');
const { z } = require('zod');
const { query } = require('../../db');
const cache = require('../../cache');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN, MANAGER } = require('../../middleware/auth');

const router = express.Router();
router.use(authenticate, authorize(ADMIN, MANAGER));

const REVENUE_STATUSES = `('paid','shipped','delivered')`;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const dateRange = z.object({ from: isoDate.optional(), to: isoDate.optional() });

function range({ from, to }) {
  const end = to || new Date().toISOString().slice(0, 10);
  const start = from || new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  return { start, end };
}

// Reports are heavy aggregate queries, so they are cached for 60s.
router.get('/sales', validate({ query: dateRange }), async (req, res) => {
  const { start, end } = range(req.valid.query);
  const result = await cache.remember(`reports:sales:${start}:${end}`, 60, async () => {
    const totals = await query(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents),0) AS revenue_cents
         FROM sales_orders
        WHERE status IN ${REVENUE_STATUSES} AND created_at >= $1::date AND created_at < $2::date + 1`,
      [start, end]
    );
    const daily = await query(
      `SELECT to_char(created_at::date, 'YYYY-MM-DD') AS day, COUNT(*) AS orders,
              SUM(total_cents) AS revenue_cents
         FROM sales_orders
        WHERE status IN ${REVENUE_STATUSES} AND created_at >= $1::date AND created_at < $2::date + 1
        GROUP BY 1 ORDER BY 1`,
      [start, end]
    );
    return { from: start, to: end, ...totals.rows[0], daily: daily.rows };
  });
  res.json(result);
});

router.get(
  '/top-products',
  validate({ query: dateRange.extend({ limit: z.coerce.number().int().min(1).max(50).default(5) }) }),
  async (req, res) => {
    const { start, end } = range(req.valid.query);
    const { limit } = req.valid.query;
    const result = await cache.remember(`reports:top:${start}:${end}:${limit}`, 60, async () => {
      const { rows } = await query(
        `SELECT p.id AS product_id, p.sku, p.name,
                SUM(i.quantity) AS units_sold, SUM(i.quantity * i.unit_price_cents) AS revenue_cents
           FROM sales_order_items i
           JOIN sales_orders o ON o.id = i.sales_order_id
           JOIN products p ON p.id = i.product_id
          WHERE o.status IN ${REVENUE_STATUSES}
            AND o.created_at >= $1::date AND o.created_at < $2::date + 1
          GROUP BY p.id ORDER BY units_sold DESC LIMIT $3`,
        [start, end, limit]
      );
      return { from: start, to: end, data: rows };
    });
    res.json(result);
  }
);

module.exports = router;
