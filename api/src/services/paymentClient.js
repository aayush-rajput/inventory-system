const crypto = require('crypto');
const config = require('../config');
const { requestJson } = require('../utils/httpClient');

/**
 * Talks to the (mock) payment service.
 * Idempotency-Key = "order-<id>": if we retry because of a timeout, the payment service
 * recognises the key and returns the SAME payment instead of charging twice.
 */
function createPayment({ orderId, amountCents }) {
  return requestJson(`${config.payment.url}/payments`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `order-${orderId}` },
    body: {
      orderId,
      amountCents,
      currency: config.baseCurrency,
      callbackUrl: config.payment.callbackUrl,
    },
    timeoutMs: 3000,
    retries: 3,
  });
}

const sign = (rawBody) =>
  crypto.createHmac('sha256', config.payment.webhookSecret).update(rawBody).digest('hex');

/** Verify the webhook really came from the payment service (HMAC-SHA256 of the raw body). */
function verifySignature(rawBody, signature) {
  if (!rawBody || !signature) return false;
  const expected = Buffer.from(sign(rawBody), 'hex');
  let received;
  try {
    received = Buffer.from(String(signature), 'hex');
  } catch {
    return false;
  }
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

module.exports = { createPayment, verifySignature, sign };
