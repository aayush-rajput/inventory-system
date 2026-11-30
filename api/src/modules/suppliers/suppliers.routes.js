const express = require('express');
const { z } = require('zod');
const { query } = require('../../db');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN, MANAGER } = require('../../middleware/auth');
const { idParam, pagination, pageMeta, audit } = require('../../utils/helpers');
const { notFound } = require('../../utils/errors');

const router = express.Router();
router.use(authenticate, authorize(ADMIN, MANAGER));

const body = z.object({
  name: z.string().min(1).max(200),
  email: z.string().email().optional(),
  phone: z.string().max(30).optional(),
});

router.get('/', validate({ query: z.object(pagination) }), async (req, res) => {
  const { page, limit } = req.valid.query;
  const total = (await query('SELECT COUNT(*) AS n FROM suppliers WHERE is_active')).rows[0].n;
  const { rows } = await query(
    'SELECT * FROM suppliers WHERE is_active ORDER BY id LIMIT $1 OFFSET $2',
    [limit, (page - 1) * limit]
  );
  res.json({ data: rows, meta: pageMeta(page, limit, total) });
});

router.get('/:id', validate({ params: idParam }), async (req, res) => {
  const { rows } = await query('SELECT * FROM suppliers WHERE id = $1', [req.valid.params.id]);
  if (!rows[0]) throw notFound('Supplier not found');
  res.json(rows[0]);
});

router.post('/', validate({ body }), async (req, res) => {
  const b = req.valid.body;
  const { rows } = await query(
    'INSERT INTO suppliers (name, email, phone) VALUES ($1,$2,$3) RETURNING *',
    [b.name, b.email ?? null, b.phone ?? null]
  );
  await audit({ query }, req.user.id, 'supplier.create', 'supplier', rows[0].id);
  res.status(201).json(rows[0]);
});

router.patch(
  '/:id',
  validate({
    params: idParam,
    body: body.partial().extend({ isActive: z.boolean().optional() }),
  }),
  async (req, res) => {
    const b = req.valid.body;
    const { rows } = await query(
      `UPDATE suppliers SET name = COALESCE($1,name), email = COALESCE($2,email),
         phone = COALESCE($3,phone), is_active = COALESCE($4,is_active) WHERE id = $5 RETURNING *`,
      [b.name ?? null, b.email ?? null, b.phone ?? null, b.isActive ?? null, req.valid.params.id]
    );
    if (!rows[0]) throw notFound('Supplier not found');
    res.json(rows[0]);
  }
);

module.exports = router;
