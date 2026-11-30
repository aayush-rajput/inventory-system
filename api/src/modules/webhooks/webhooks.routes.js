const express = require('express');
const { z } = require('zod');
const validate = require('../../middleware/validate');
const { AppError } = require('../../utils/errors');
const { verifySignature } = require('../../services/paymentClient');
const salesOrders = require('../salesOrders/salesOrders.service');

const router = express.Router();

/**
 * Payment provider -> us. No JWT here (the provider has no user account);
 * instead we trust the request only if the HMAC signature of the RAW body matches.
 */
router.post(
  '/payments',
  (req, _res, next) => {
    if (!verifySignature(req.rawBody, req.get('x-signature'))) {
      return next(new AppError(401, 'INVALID_SIGNATURE', 'Webhook signature check failed'));
    }
    next();
  },
  validate({
    body: z.object({
      eventId: z.string().optional(),
      paymentId: z.string().min(1),
      orderId: z.number().int().positive(),
      status: z.enum(['succeeded', 'failed']),
    }),
  }),
  async (req, res) => {
    const outcome = await salesOrders.handlePaymentResult(req.valid.body);
    res.json({ received: true, outcome });
  }
);

module.exports = router;
