const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const pinoHttp = require('pino-http');
const swaggerUi = require('swagger-ui-express');

const logger = require('./logger');
const { query } = require('./db');
const openapi = require('./docs/openapi');
const { globalLimiter } = require('./middleware/rateLimit');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

const authRoutes = require('./modules/auth/auth.routes');
const usersRoutes = require('./modules/users/users.routes');
const { router: productsRoutes, categoriesRouter } = require('./modules/products/products.routes');
const suppliersRoutes = require('./modules/suppliers/suppliers.routes');
const customersRoutes = require('./modules/customers/customers.routes');
const inventoryRoutes = require('./modules/inventory/inventory.routes');
const purchaseOrdersRoutes = require('./modules/purchaseOrders/purchaseOrders.routes');
const salesOrdersRoutes = require('./modules/salesOrders/salesOrders.routes');
const webhooksRoutes = require('./modules/webhooks/webhooks.routes');
const reportsRoutes = require('./modules/reports/reports.routes');
const auditRoutes = require('./modules/audit/audit.routes');

function createApp() {
  const app = express();
  app.disable('x-powered-by');

  // Swagger UI needs inline scripts, so it is mounted before helmet's strict CSP.
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  app.get('/openapi.json', (_req, res) => res.json(openapi));

  app.use(helmet());
  app.use(cors());

  // Request logging with a request id (reused from X-Request-Id if the caller sent one).
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = req.headers['x-request-id'] || crypto.randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
    })
  );

  // Keep the raw bytes: webhook signature verification must hash exactly what was sent.
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );
  app.use(globalLimiter);

  app.get('/health', async (_req, res) => {
    try {
      await query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });

  app.use('/auth', authRoutes);
  app.use('/users', usersRoutes);
  app.use('/products', productsRoutes);
  app.use('/categories', categoriesRouter);
  app.use('/suppliers', suppliersRoutes);
  app.use('/customers', customersRoutes);
  app.use('/inventory', inventoryRoutes);
  app.use('/purchase-orders', purchaseOrdersRoutes);
  app.use('/sales-orders', salesOrdersRoutes);
  app.use('/webhooks', webhooksRoutes);
  app.use('/reports', reportsRoutes);
  app.use('/audit-logs', auditRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
