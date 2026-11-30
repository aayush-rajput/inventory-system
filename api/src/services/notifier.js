const config = require('../config');
const logger = require('../logger');
const { sendMail } = require('./mailer');
const { requestJson } = require('../utils/httpClient');
const { query } = require('../db');

/** Low-stock alert: email (Mailpit) and, if configured, a free Discord webhook. */
async function notifyLowStock(items) {
  if (!items.length) return;
  const lines = items.map((i) => `- ${i.sku} ${i.name}: ${i.quantity} left (reorder level ${i.reorderLevel})`);
  const text = `Low stock alert:\n${lines.join('\n')}`;

  await sendMail({ to: config.smtp.alertTo, subject: 'Low stock alert', text });

  if (config.discordWebhookUrl) {
    try {
      await requestJson(config.discordWebhookUrl, {
        method: 'POST',
        body: { content: text },
        retries: 1,
      });
    } catch (err) {
      logger.warn({ err: err.message }, 'discord webhook failed');
    }
  }
}

async function notifyOrderPaid(orderId) {
  const { rows } = await query(
    `SELECT o.id, o.total_cents, c.email, c.name
       FROM sales_orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1`,
    [orderId]
  );
  const o = rows[0];
  if (!o || !o.email) return;
  await sendMail({
    to: o.email,
    subject: `Payment received for order #${o.id}`,
    text: `Hi ${o.name}, we received your payment of ${(o.total_cents / 100).toFixed(2)} for order #${o.id}.`,
  });
}

module.exports = { notifyLowStock, notifyOrderPaid };
