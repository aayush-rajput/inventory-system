const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const config = require('../../config');
const { query, withTransaction } = require('../../db');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN } = require('../../middleware/auth');
const { idParam, audit } = require('../../utils/helpers');
const { notFound } = require('../../utils/errors');

const router = express.Router();
router.use(authenticate, authorize(ADMIN)); // the whole module is admin-only

const roleEnum = z.enum(['admin', 'manager', 'staff']);

router.get('/', async (_req, res) => {
  const { rows } = await query(
    'SELECT id, name, email, role, is_active, created_at FROM users ORDER BY id'
  );
  res.json({ data: rows });
});

router.post(
  '/',
  validate({
    body: z.object({
      name: z.string().min(1).max(100),
      email: z.string().email().toLowerCase(),
      password: z.string().min(8).max(100),
      role: roleEnum,
    }),
  }),
  async (req, res) => {
    const { name, email, password, role } = req.valid.body;
    const hash = await bcrypt.hash(password, config.bcryptRounds);
    const user = await withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,$4)
         RETURNING id, name, email, role, is_active`,
        [name, email, hash, role]
      );
      await audit(c, req.user.id, 'user.create', 'user', rows[0].id, { role });
      return rows[0];
    });
    res.status(201).json(user);
  }
);

router.patch(
  '/:id',
  validate({
    params: idParam,
    body: z
      .object({ role: roleEnum, is_active: z.boolean() })
      .partial()
      .refine((b) => Object.keys(b).length > 0, 'Provide role and/or is_active'),
  }),
  async (req, res) => {
    const { id } = req.valid.params;
    const { role, is_active: isActive } = req.valid.body;
    const { rows } = await query(
      `UPDATE users SET role = COALESCE($1, role), is_active = COALESCE($2, is_active)
       WHERE id = $3 RETURNING id, name, email, role, is_active`,
      [role ?? null, isActive ?? null, id]
    );
    if (!rows[0]) throw notFound('User not found');
    await audit({ query }, req.user.id, 'user.update', 'user', id, req.valid.body);
    res.json(rows[0]);
  }
);

module.exports = router;
