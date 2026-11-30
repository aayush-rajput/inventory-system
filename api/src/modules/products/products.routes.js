const express = require('express');
const { z } = require('zod');
const { query, withTransaction } = require('../../db');
const cache = require('../../cache');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN, MANAGER } = require('../../middleware/auth');
const { idParam, pagination, pageMeta, audit } = require('../../utils/helpers');
const { notFound } = require('../../utils/errors');
const currency = require('../../services/currency');
const config = require('../../config');

const router = express.Router();
const categoriesRouter = express.Router();

router.use(authenticate);
categoriesRouter.use(authenticate);

const SELECT_PRODUCT = `
  SELECT p.id, p.sku, p.name, p.description, p.category_id, c.name AS category,
         p.price_cents, p.reorder_level, p.is_active, COALESCE(i.quantity, 0) AS quantity,
         p.created_at, p.updated_at
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN inventory  i ON i.product_id = p.id`;

const productBody = z.object({
  sku: z.string().min(1).max(50),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  categoryId: z.number().int().positive().optional(),
  priceCents: z.number().int().min(0),
  reorderLevel: z.number().int().min(0).default(5),
  initialStock: z.number().int().min(0).default(0),
});

router.get(
  '/',
  validate({
    query: z.object({
      q: z.string().max(100).optional(),
      categoryId: z.coerce.number().int().positive().optional(),
      includeInactive: z.enum(['true', 'false']).default('false'),
      ...pagination,
    }),
  }),
  async (req, res) => {
    const { q, categoryId, includeInactive, page, limit } = req.valid.query;

    // Cached for 30s. Anything that changes products or stock calls cache.delByPrefix('products:').
    const key = `products:list:${JSON.stringify(req.valid.query)}`;
    const result = await cache.remember(key, 30, async () => {
      const where = [];
      const params = [];
      if (includeInactive !== 'true') where.push('p.is_active = TRUE');
      if (q) {
        params.push(`%${q}%`);
        where.push(`(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length})`);
      }
      if (categoryId) {
        params.push(categoryId);
        where.push(`p.category_id = $${params.length}`);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

      const total = (await query(`SELECT COUNT(*) AS n FROM products p ${clause}`, params)).rows[0].n;
      const { rows } = await query(
        `${SELECT_PRODUCT} ${clause} ORDER BY p.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, (page - 1) * limit]
      );
      return { data: rows, meta: pageMeta(page, limit, total) };
    });
    res.json(result);
  }
);

router.get('/:id', validate({ params: idParam }), async (req, res) => {
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.id = $1`, [req.valid.params.id]);
  if (!rows[0]) throw notFound('Product not found');
  res.json(rows[0]);
});

// Price in another currency, using a free public exchange-rate API (cached + retried).
router.get(
  '/:id/price',
  validate({
    params: idParam,
    query: z.object({ currency: z.string().length(3).toUpperCase().default('USD') }),
  }),
  async (req, res) => {
    const { rows } = await query('SELECT id, name, price_cents FROM products WHERE id = $1', [
      req.valid.params.id,
    ]);
    if (!rows[0]) throw notFound('Product not found');
    const target = req.valid.query.currency;
    const { rate, convertedCents } = await currency.convert(
      rows[0].price_cents,
      config.baseCurrency,
      target
    );
    res.json({
      productId: rows[0].id,
      name: rows[0].name,
      base: { currency: config.baseCurrency, cents: rows[0].price_cents },
      converted: { currency: target, cents: convertedCents, rate },
    });
  }
);

router.post(
  '/',
  authorize(ADMIN, MANAGER),
  validate({ body: productBody }),
  async (req, res) => {
    const b = req.valid.body;
    const product = await withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO products (sku, name, description, category_id, price_cents, reorder_level)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [b.sku, b.name, b.description ?? null, b.categoryId ?? null, b.priceCents, b.reorderLevel]
      );
      const id = rows[0].id;
      await c.query('INSERT INTO inventory (product_id, quantity) VALUES ($1,$2)', [id, b.initialStock]);
      if (b.initialStock > 0) {
        await c.query(
          `INSERT INTO stock_movements (product_id, change, reason, created_by)
           VALUES ($1,$2,'adjustment',$3)`,
          [id, b.initialStock, req.user.id]
        );
      }
      await audit(c, req.user.id, 'product.create', 'product', id, { sku: b.sku });
      return id;
    });
    await cache.delByPrefix('products:');
    const { rows } = await query(`${SELECT_PRODUCT} WHERE p.id = $1`, [product]);
    res.status(201).json(rows[0]);
  }
);

router.patch(
  '/:id',
  authorize(ADMIN, MANAGER),
  validate({
    params: idParam,
    body: productBody
      .omit({ initialStock: true })
      .partial()
      .extend({ isActive: z.boolean().optional() })
      .refine((b) => Object.keys(b).length > 0, 'Provide at least one field'),
  }),
  async (req, res) => {
    const { id } = req.valid.params;
    const b = req.valid.body;
    const { rowCount } = await query(
      `UPDATE products SET
         sku = COALESCE($1, sku), name = COALESCE($2, name), description = COALESCE($3, description),
         category_id = COALESCE($4, category_id), price_cents = COALESCE($5, price_cents),
         reorder_level = COALESCE($6, reorder_level), is_active = COALESCE($7, is_active),
         updated_at = now()
       WHERE id = $8`,
      [
        b.sku ?? null, b.name ?? null, b.description ?? null, b.categoryId ?? null,
        b.priceCents ?? null, b.reorderLevel ?? null, b.isActive ?? null, id,
      ]
    );
    if (!rowCount) throw notFound('Product not found');
    await audit({ query }, req.user.id, 'product.update', 'product', id, b);
    await cache.delByPrefix('products:');
    const { rows } = await query(`${SELECT_PRODUCT} WHERE p.id = $1`, [id]);
    res.json(rows[0]);
  }
);

// "Delete" is a soft delete: the row stays so historical orders remain valid.
router.delete('/:id', authorize(ADMIN), validate({ params: idParam }), async (req, res) => {
  const { id } = req.valid.params;
  const { rowCount } = await query(
    'UPDATE products SET is_active = FALSE, updated_at = now() WHERE id = $1',
    [id]
  );
  if (!rowCount) throw notFound('Product not found');
  await audit({ query }, req.user.id, 'product.deactivate', 'product', id);
  await cache.delByPrefix('products:');
  res.status(204).end();
});

// ---- categories ----
categoriesRouter.get('/', async (_req, res) => {
  const { rows } = await query('SELECT id, name FROM categories ORDER BY name');
  res.json({ data: rows });
});

categoriesRouter.post(
  '/',
  authorize(ADMIN, MANAGER),
  validate({ body: z.object({ name: z.string().min(1).max(100) }) }),
  async (req, res) => {
    const { rows } = await query('INSERT INTO categories (name) VALUES ($1) RETURNING id, name', [
      req.valid.body.name,
    ]);
    res.status(201).json(rows[0]);
  }
);

module.exports = { router, categoriesRouter };
