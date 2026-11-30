const express = require('express');
const { z } = require('zod');
const { query } = require('../../db');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN, MANAGER } = require('../../middleware/auth');
const { idParam, pagination, pageMeta } = require('../../utils/helpers');
const { notFound, badRequest } = require('../../utils/errors');
const service = require('./salesOrders.service');

const router = express.Router();
router.use(authenticate);

const STATUSES = ['pending', 'paid', 'shipped', 'delivered', 'cancelled'];

router.get(
  '/',
  validate({
    query: z.object({
      status: z.enum(STATUSES).optional(),
      customerId: z.coerce.number().int().positive().optional(),
      ...pagination,
    }),
  }),
  async (req, res) => {
    const { status, customerId, page, limit } = req.valid.query;
    const where = [];
    const params = [];
    if (status) {
      params.push(status);
      where.push(`status = $${params.length}`);
    }
    if (customerId) {
      params.push(customerId);
      where.push(`customer_id = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await query(`SELECT COUNT(*) AS n FROM sales_orders ${clause}`, params)).rows[0].n;
    const { rows } = await query(
      `SELECT * FROM sales_orders ${clause} ORDER BY id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit]
    );
    res.json({ data: rows, meta: pageMeta(page, limit, total) });
  }
);

router.get('/:id', validate({ params: idParam }), async (req, res) => {
  const order = await service.getOrder({ query }, req.valid.params.id);
  if (!order) throw notFound('Order not found');
  res.json(order);
});

router.post(
  '/',
  validate({
    body: z.object({
      customerId: z.number().int().positive(),
      items: z
        .array(
          z.object({
            productId: z.number().int().positive(),
            quantity: z.number().int().positive().max(10000),
          })
        )
        .min(1)
        .max(100),
    }),
  }),
  async (req, res) => {
    const key = req.get('Idempotency-Key');
    if (key && key.length > 100) throw badRequest('Idempotency-Key too long');
    const { order, created } = await service.createOrder(req.user, req.valid.body, key);
    // 201 = new order; 200 = we already had an order for this Idempotency-Key
    res.status(created ? 201 : 200).json(order);
  }
);

// (Re)start payment for a pending order, e.g. if the payment service was down at checkout.
router.post('/:id/pay', validate({ params: idParam }), async (req, res) => {
  const payment = await service.initiatePayment(req.valid.params.id);
  res.status(202).json(payment);
});

router.patch(
  '/:id/status',
  authorize(ADMIN, MANAGER),
  validate({ params: idParam, body: z.object({ status: z.enum(STATUSES) }) }),
  async (req, res) => {
    const order = await service.changeStatus(req.user, req.valid.params.id, req.valid.body.status);
    res.json(order);
  }
);

module.exports = router;
