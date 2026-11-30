/**
 * MOCK PAYMENT PROVIDER (a stand-in for Stripe/Razorpay, 100% free and offline).
 *
 *  POST /payments   { orderId, amountCents, currency, callbackUrl, simulate? }
 *      -> 201 { paymentId, status: "processing" } immediately
 *      -> a moment later, POSTs a SIGNED webhook to callbackUrl with the final result
 *  GET  /payments/:id
 *
 *  - Idempotency-Key header: the same key returns the same payment (safe retries).
 *  - simulate: "succeed" | "fail" forces the outcome (handy for demos/tests);
 *    otherwise it fails randomly with probability PAYMENT_FAIL_RATE (default 0.2).
 *  - The webhook carries  x-signature = HMAC-SHA256(rawBody, WEBHOOK_SECRET)  (hex).
 *    Failed webhook deliveries are retried with exponential backoff.
 */
const crypto = require('crypto');
const express = require('express');

const PORT = Number(process.env.PORT || 4000);
const SECRET = process.env.WEBHOOK_SECRET || 'dev-webhook-secret';
const FAIL_RATE = Number(process.env.PAYMENT_FAIL_RATE ?? 0.2);
const DELAY_MS = Number(process.env.PAYMENT_DELAY_MS ?? 1500);
const MAX_DELIVERY_ATTEMPTS = 5;

const app = express();
app.use(express.json());

const payments = new Map(); // paymentId -> payment
const keys = new Map(); // idempotency key -> paymentId

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.post('/payments', (req, res) => {
  const key = req.get('Idempotency-Key');
  if (key && keys.has(key)) return res.status(200).json(payments.get(keys.get(key)));

  const { orderId, amountCents, currency = 'INR', callbackUrl, simulate } = req.body || {};
  if (!Number.isInteger(orderId) || !Number.isInteger(amountCents) || !callbackUrl) {
    return res.status(400).json({ error: 'orderId, amountCents (integers) and callbackUrl are required' });
  }

  const payment = {
    paymentId: `pay_${crypto.randomUUID().slice(0, 8)}`,
    orderId,
    amountCents,
    currency,
    status: 'processing',
    createdAt: new Date().toISOString(),
  };
  payments.set(payment.paymentId, payment);
  if (key) keys.set(key, payment.paymentId);

  res.status(201).json(payment);
  setTimeout(() => settle(payment, callbackUrl, simulate), DELAY_MS);
});

app.get('/payments/:id', (req, res) => {
  const payment = payments.get(req.params.id);
  if (!payment) return res.status(404).json({ error: 'not found' });
  res.json(payment);
});

async function settle(payment, callbackUrl, simulate) {
  const succeeded = simulate === 'succeed' ? true : simulate === 'fail' ? false : Math.random() >= FAIL_RATE;
  payment.status = succeeded ? 'succeeded' : 'failed';

  const raw = JSON.stringify({
    eventId: `evt_${crypto.randomUUID().slice(0, 8)}`,
    paymentId: payment.paymentId,
    orderId: payment.orderId,
    status: payment.status,
  });
  const signature = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');

  for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(callbackUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-signature': signature },
        body: raw,
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        console.log(`webhook delivered for ${payment.paymentId} (${payment.status}) on attempt ${attempt}`);
        return;
      }
      console.warn(`webhook attempt ${attempt} got HTTP ${res.status}`);
    } catch (err) {
      console.warn(`webhook attempt ${attempt} failed: ${err.message}`);
    }
    await sleep(500 * 2 ** (attempt - 1));
  }
  console.error(`giving up delivering webhook for ${payment.paymentId}`);
}

if (require.main === module) {
  app.listen(PORT, () => console.log(`payment-mock listening on :${PORT}`));
}

module.exports = app;
