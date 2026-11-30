const { z } = require('zod');

/** Write an audit-trail row. Pass the transaction client so it commits/rolls back with the change. */
async function audit(db, userId, action, entity, entityId, details = null) {
  await db.query(
    'INSERT INTO audit_logs (user_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5)',
    [userId, action, entity, entityId, details ? JSON.stringify(details) : null]
  );
}

const idParam = z.object({ id: z.coerce.number().int().positive() });

const pagination = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

const pageMeta = (page, limit, total) => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit),
});

module.exports = { audit, idParam, pagination, pageMeta };
