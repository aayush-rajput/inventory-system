const nodemailer = require('nodemailer');
const config = require('../config');
const logger = require('../logger');

// SMTP_HOST empty => email is disabled. In docker-compose it points at Mailpit (a fake inbox).
const transporter = config.smtp.host
  ? nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: false,
      ignoreTLS: true,
      connectionTimeout: 3000,
      greetingTimeout: 3000,
    })
  : null;

/** Email is "best effort": a failed email must never fail an order. */
async function sendMail({ to, subject, text }) {
  if (!transporter || !to) return false;
  try {
    await transporter.sendMail({ from: config.smtp.from, to, subject, text });
    return true;
  } catch (err) {
    logger.warn({ err: err.message, subject }, 'email failed');
    return false;
  }
}

module.exports = { sendMail };
