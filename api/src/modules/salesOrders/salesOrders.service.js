const { query, withTransaction } = require('../../db');
const cache = require('../../cache');
const logger = require('../../logger');
const paymentClient = require('../../services/paymentClient');
const { notifyLowStock, notifyOrderPaid } = require('../../services/notifier');
const { audit } = require('../../utils/helpers');
const { notFound, badRequest, conflict } = require('../../utils/errors');

/** Allowed status changes. Anything not listed here is rejected with 409. */
const TRANSITIONS = {
  pending: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};

function assertTransition(from, to) {
  if (!(TRANSITIONS[from] || []).includes(to)) {
    throw conflict(`Cannot change order from '${from}' to '${to}'`, { from, to }, 'INVALID_TRANSITION');
  }
}

async function getOrder(db, id) {
  const { rows } = await db.query('SELECT * FROM sales_orders WHERE id = $1', [id]);
  if (!rows[0]) return null;
  const items = await db.query(
    `SELECT i.product_id, p.sku, p.name, i.quantity, i.unit_price_cents
       FROM sales_order_items i JOIN products p ON p.id = i.product_id
      WHERE i.sales_order_id = $1 ORDER BY i.id`,
    [id]
  );
  return { ...rows[0], items: items.rows };
}

const invalidateCaches = () => Promise.all([cache.delByPrefix('products:'), cache.delByPrefix('reports:')]);

/**
 * CREATE ORDER - the heart of the system.
 *
 * Inside ONE transaction:
 *   1. lock each product's inventory row (SELECT ... FOR UPDATE) - other buyers wait here
 *   2. check there is enough stock
 *   3. create the order + items, reduce stock, write stock movements, write audit log
 * If anything fails, the transaction rolls back and nothing changes.
 *
 * Rows are locked in ascending product-id order so two orders containing the same products
 * can never deadlock each other.
 */
async function createOrder(user, { customerId, items }, idempotencyKey) {
  if (idempotencyKey) {
    const existing = await findByKey(idempotencyKey);
    if (existing) return { order: existing, created: false };
  }

  const lowStock = [];
  let orderId;
  try {
    orderId = await withTransaction(async (c) => {
      const customer = await c.query('SELECT 1 FROM customers WHERE id = $1', [customerId]);
      if (!customer.rowCount) throw notFound('Customer not found');

      // merge duplicate lines of the same product
      const wanted = new Map();
      for (const it of items) wanted.set(it.productId, (wanted.get(it.productId) || 0) + it.quantity);

      const locked = [];
      let total = 0;
      for (const productId of [...wanted.keys()].sort((a, b) => a - b)) {
        const { rows } = await c.query(
          `SELECT p.id, p.sku, p.name, p.price_cents, p.is_active, p.reorder_level, i.quantity
             FROM products p JOIN inventory i ON i.product_id = p.id
            WHERE p.id = $1 FOR UPDATE OF i`,
          [productId]
        );
        const row = rows[0];
        if (!row) throw notFound(`Product ${productId} not found`);
        if (!row.is_active) throw badRequest(`Product ${productId} is inactive`, undefined, 'PRODUCT_INACTIVE');
        const qty = wanted.get(productId);
        if (row.quantity < qty) {
          throw conflict(
            'Insufficient stock',
            { productId, requested: qty, available: row.quantity },
            'INSUFFICIENT_STOCK'
          );
        }
        total += row.price_cents * qty;
        locked.push({ ...row, qty });
      }

      const { rows } = await c.query(
        `INSERT INTO sales_orders (customer_id, status, total_cents, idempotency_key, created_by)
         VALUES ($1,'pending',$2,$3,$4) RETURNING id`,
        [customerId, total, idempotencyKey || null, user.id]
      );
      const id = rows[0].id;

      for (const l of locked) {
        await c.query(
          'UPDATE inventory SET quantity = quantity - $1, updated_at = now() WHERE product_id = $2',
          [l.qty, l.id]
        );
        await c.query(
          `INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit_price_cents)
           VALUES ($1,$2,$3,$4)`,
          [id, l.id, l.qty, l.price_cents]
        );
        await c.query(
          `INSERT INTO stock_movements (product_id, change, reason, reference_type, reference_id, created_by)
           VALUES ($1,$2,'sale','sales_order',$3,$4)`,
          [l.id, -l.qty, id, user.id]
        );
        const after = l.quantity - l.qty;
        if (l.quantity > l.reorder_level && after <= l.reorder_level) {
          lowStock.push({ sku: l.sku, name: l.name, quantity: after, reorderLevel: l.reorder_level });
        }
      }
      await audit(c, user.id, 'sales_order.create', 'sales_order', id, { total });
      return id;
    });
  } catch (err) {
    // Two requests with the same idempotency key raced: the loser hits the UNIQUE constraint.
    if (err.code === '23505' && idempotencyKey) {
      const existing = await findByKey(idempotencyKey);
      if (existing) return { order: existing, created: false };
    }
    throw err;
  }

  // ---- after commit: side effects that must NOT be able to roll the order back ----
  await invalidateCaches();
  notifyLowStock(lowStock).catch((err) => logger.warn({ err: err.message }, 'low stock notify failed'));
  try {
    await initiatePayment(orderId);
  } catch (err) {
    // Order stays 'pending' with no payment yet; client can call POST /sales-orders/:id/pay later.
    logger.error({ err: err.message, orderId }, 'could not start payment');
  }
  return { order: await getOrder({ query }, orderId), created: true };
}

async function findByKey(key) {
  const { rows } = await query('SELECT id FROM sales_orders WHERE idempotency_key = $1', [key]);
  return rows[0] ? getOrder({ query }, rows[0].id) : null;
}

/** Ask the payment service to charge the order. The RESULT arrives later via webhook. */
async function initiatePayment(orderId) {
  const { rows } = await query('SELECT id, total_cents, status FROM sales_orders WHERE id = $1', [orderId]);
  if (!rows[0]) throw notFound('Order not found');
  if (rows[0].status !== 'pending') {
    throw conflict(`Order is ${rows[0].status}, payment not needed`, undefined, 'INVALID_STATE');
  }
  const payment = await paymentClient.createPayment({
    orderId: rows[0].id,
    amountCents: rows[0].total_cents,
  });
  await query('UPDATE sales_orders SET payment_id = $1, updated_at = now() WHERE id = $2', [
    payment.paymentId,
    orderId,
  ]);
  return payment;
}

/** Put the stock of a pending/paid order back and mark it cancelled. Caller holds the order lock. */
async function restockAndCancel(c, orderId, userId, reason) {
  const items = await c.query(
    `SELECT product_id, quantity FROM sales_order_items WHERE sales_order_id = $1 ORDER BY product_id`,
    [orderId]
  );
  for (const it of items.rows) {
    await c.query(
      'UPDATE inventory SET quantity = quantity + $1, updated_at = now() WHERE product_id = $2',
      [it.quantity, it.product_id]
    );
    await c.query(
      `INSERT INTO stock_movements (product_id, change, reason, reference_type, reference_id, created_by)
       VALUES ($1,$2,'sale_cancel','sales_order',$3,$4)`,
      [it.product_id, it.quantity, orderId, userId]
    );
  }
  await c.query(`UPDATE sales_orders SET status = 'cancelled', updated_at = now() WHERE id = $1`, [orderId]);
  await audit(c, userId, 'sales_order.cancel', 'sales_order', orderId, { reason });
}

/** Manual status change by a manager/admin (paid, shipped, delivered, cancelled). */
async function changeStatus(user, orderId, newStatus) {
  await withTransaction(async (c) => {
    const { rows } = await c.query('SELECT status FROM sales_orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!rows[0]) throw notFound('Order not found');
    assertTransition(rows[0].status, newStatus);

    if (newStatus === 'cancelled') {
      await restockAndCancel(c, orderId, user.id, 'manual');
    } else {
      await c.query('UPDATE sales_orders SET status = $1, updated_at = now() WHERE id = $2', [newStatus, orderId]);
      await audit(c, user.id, `sales_order.${newStatus}`, 'sales_order', orderId);
    }
  });
  await invalidateCaches();
  return getOrder({ query }, orderId);
}

/**
 * Called by the payment webhook. Idempotent: payment providers may deliver the same event
 * more than once, so anything that is no longer 'pending' is simply acknowledged and ignored.
 */
async function handlePaymentResult({ orderId, paymentId, status }) {
  const outcome = await withTransaction(async (c) => {
    const { rows } = await c.query('SELECT status FROM sales_orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!rows[0]) throw notFound('Order not found');
    if (rows[0].status !== 'pending') return 'ignored';

    if (status === 'succeeded') {
      await c.query(
        `UPDATE sales_orders SET status = 'paid', payment_id = $1, updated_at = now() WHERE id = $2`,
        [paymentId, orderId]
      );
      await audit(c, null, 'sales_order.paid', 'sales_order', orderId, { paymentId });
      return 'paid';
    }
    await restockAndCancel(c, orderId, null, 'payment_failed');
    return 'cancelled';
  });

  if (outcome !== 'ignored') await invalidateCaches();
  if (outcome === 'paid') {
    notifyOrderPaid(orderId).catch((err) => logger.warn({ err: err.message }, 'paid email failed'));
  }
  return outcome;
}

module.exports = {
  TRANSITIONS,
  assertTransition,
  getOrder,
  createOrder,
  initiatePayment,
  changeStatus,
  handlePaymentResult,
};
