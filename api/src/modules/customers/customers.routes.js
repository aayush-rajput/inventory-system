const express = require('express');
const { z } = require('zod');
const { query } = require('../../db');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { idParam, pagination, pageMeta } = require('../../utils/helpers');
const { notFound } = require('../../utils/errors');

const router = express.Router();
router.use(authenticate); // every role may work with customers

const body = z.object({
  name: z.string().min(1).max(200),
  email: z.string().email().optional(),
  phone: z.string().max(30).optional(),
  pincode: z.string().regex(/^\d{6}$/, 'Pincode must be 6 digits').optional(),
});

router.get(
  '/',
  validate({ query: z.object({ q: z.string().max(100).optional(), ...pagination }) }),
  async (req, res) => {
    const { q, page, limit } = req.valid.query;
    const params = [];
    let where = '';
    if (q) {
      params.push(`%${q}%`);
      where = 'WHERE name ILIKE $1 OR email ILIKE $1';
    }
    const total = (await query(`SELECT COUNT(*) AS n FROM customers ${where}`, params)).rows[0].n;
    const { rows } = await query(
      `SELECT * FROM customers ${where} ORDER BY id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit]
    );
    res.json({ data: rows, meta: pageMeta(page, limit, total) });
  }
);

router.get('/:id', validate({ params: idParam }), async (req, res) => {
  const { rows } = await query('SELECT * FROM customers WHERE id = $1', [req.valid.params.id]);
  if (!rows[0]) throw notFound('Customer not found');
  res.json(rows[0]);
});

router.post('/', validate({ body }), async (req, res) => {
  const b = req.valid.body;
  const { rows } = await query(
    'INSERT INTO customers (name, email, phone, pincode) VALUES ($1,$2,$3,$4) RETURNING *',
    [b.name, b.email ?? null, b.phone ?? null, b.pincode ?? null]
  );
  res.status(201).json(rows[0]);
});

router.patch('/:id', validate({ params: idParam, body: body.partial() }), async (req, res) => {
  const b = req.valid.body;
  const { rows } = await query(
    `UPDATE customers SET name = COALESCE($1,name), email = COALESCE($2,email),
       phone = COALESCE($3,phone), pincode = COALESCE($4,pincode) WHERE id = $5 RETURNING *`,
    [b.name ?? null, b.email ?? null, b.phone ?? null, b.pincode ?? null, req.valid.params.id]
  );
  if (!rows[0]) throw notFound('Customer not found');
  res.json(rows[0]);
});

module.exports = router;
