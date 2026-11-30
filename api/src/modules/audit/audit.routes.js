const express = require('express');
const { z } = require('zod');
const { query } = require('../../db');
const validate = require('../../middleware/validate');
const { authenticate, authorize, ADMIN } = require('../../middleware/auth');
const { pagination, pageMeta } = require('../../utils/helpers');

const router = express.Router();
router.use(authenticate, authorize(ADMIN));

router.get(
  '/',
  validate({
    query: z.object({
      entity: z.string().max(50).optional(),
      entityId: z.coerce.number().int().optional(),
      ...pagination,
    }),
  }),
  async (req, res) => {
    const { entity, entityId, page, limit } = req.valid.query;
    const where = [];
    const params = [];
    if (entity) {
      params.push(entity);
      where.push(`entity = $${params.length}`);
    }
    if (entityId) {
      params.push(entityId);
      where.push(`entity_id = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await query(`SELECT COUNT(*) AS n FROM audit_logs ${clause}`, params)).rows[0].n;
    const { rows } = await query(
      `SELECT * FROM audit_logs ${clause} ORDER BY id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit]
    );
    res.json({ data: rows, meta: pageMeta(page, limit, total) });
  }
);

module.exports = router;
