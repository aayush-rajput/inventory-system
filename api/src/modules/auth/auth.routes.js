const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const config = require('../../config');
const { query } = require('../../db');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { authLimiter } = require('../../middleware/rateLimit');
const { unauthorized } = require('../../utils/errors');

const router = express.Router();

const credentials = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(100),
});

const sign = (user) =>
  jwt.sign({ role: user.role, email: user.email }, config.jwtSecret, {
    subject: String(user.id),
    expiresIn: config.jwtExpiresIn,
  });

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role });

// Public self-registration always creates a lowest-privilege "staff" user.
// Only an admin can create managers/admins (see /users).
router.post(
  '/register',
  authLimiter,
  validate({ body: credentials.extend({ name: z.string().min(1).max(100) }) }),
  async (req, res) => {
    const { name, email, password } = req.valid.body;
    const hash = await bcrypt.hash(password, config.bcryptRounds);
    const { rows } = await query(
      `INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,'staff')
       RETURNING id, name, email, role`,
      [name, email, hash]
    );
    res.status(201).json({ user: rows[0], token: sign(rows[0]) });
  }
);

router.post('/login', authLimiter, validate({ body: credentials }), async (req, res) => {
  const { email, password } = req.valid.body;
  const { rows } = await query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  // Same error for "no such user" and "wrong password" so attackers can't discover valid emails.
  const ok = user && user.is_active && (await bcrypt.compare(password, user.password_hash));
  if (!ok) throw unauthorized('Invalid email or password');
  res.json({ user: publicUser(user), token: sign(user) });
});

router.get('/me', authenticate, async (req, res) => {
  const { rows } = await query('SELECT id, name, email, role FROM users WHERE id = $1', [
    req.user.id,
  ]);
  res.json({ user: rows[0] });
});

module.exports = router;
