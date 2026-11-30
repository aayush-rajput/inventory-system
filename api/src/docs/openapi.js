// OpenAPI 3 description of the API. Served as interactive docs at /docs and raw JSON at /openapi.json.
// Small helpers keep the paths readable.

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema) => ({ 'application/json': { schema } });
const body = (schema) => ({ required: true, content: json(schema) });
const ok = (description, schema) => ({
  description,
  ...(schema ? { content: json(schema) } : {}),
});
const errors = {
  400: { description: 'Validation error', content: json(ref('Error')) },
  401: { description: 'Missing/invalid token', content: json(ref('Error')) },
  403: { description: 'Role not allowed', content: json(ref('Error')) },
  404: { description: 'Not found', content: json(ref('Error')) },
  409: { description: 'Conflict (stock, state, duplicate)', content: json(ref('Error')) },
};
const secured = [{ bearerAuth: [] }];
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'integer' } };
const pageParams = [
  { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
  { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } },
];

const op = (tag, summary, extra = {}) => ({
  tags: [tag],
  summary,
  security: extra.public ? [] : secured,
  parameters: extra.parameters,
  requestBody: extra.requestBody,
  responses: { ...(extra.responses || { 200: ok('OK') }), ...(extra.public ? {} : errors) },
});

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'Inventory & Order Management API',
    version: '1.0.0',
    description:
      'Backend for managing products, stock, suppliers, purchase orders and sales orders.\n\n' +
      '**Try it:** POST /auth/login with `admin@example.com` / `Admin@123`, copy the token, ' +
      'click **Authorize** and paste it.\n\nRoles: `admin` > `manager` > `staff`.',
  },
  servers: [{ url: '/' }],
  tags: [
    'Auth', 'Users', 'Products', 'Categories', 'Suppliers', 'Customers', 'Inventory',
    'Purchase Orders', 'Sales Orders', 'Reports', 'Audit', 'Webhooks', 'System',
  ].map((name) => ({ name })),
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: { type: 'string', example: 'INSUFFICIENT_STOCK' },
          message: { type: 'string' },
          details: {},
          requestId: { type: 'string' },
        },
      },
      Credentials: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', example: 'admin@example.com' },
          password: { type: 'string', example: 'Admin@123' },
        },
      },
      RegisterBody: {
        type: 'object',
        required: ['name', 'email', 'password'],
        properties: {
          name: { type: 'string' },
          email: { type: 'string' },
          password: { type: 'string', minLength: 8 },
        },
      },
      UserBody: {
        type: 'object',
        required: ['name', 'email', 'password', 'role'],
        properties: {
          name: { type: 'string' },
          email: { type: 'string' },
          password: { type: 'string' },
          role: { type: 'string', enum: ['admin', 'manager', 'staff'] },
        },
      },
      ProductBody: {
        type: 'object',
        required: ['sku', 'name', 'priceCents'],
        properties: {
          sku: { type: 'string', example: 'EL-100' },
          name: { type: 'string', example: 'Webcam HD' },
          description: { type: 'string' },
          categoryId: { type: 'integer' },
          priceCents: { type: 'integer', example: 149900, description: 'Price in paise' },
          reorderLevel: { type: 'integer', default: 5 },
          initialStock: { type: 'integer', default: 0 },
        },
      },
      SupplierBody: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } },
      },
      CustomerBody: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string' },
          email: { type: 'string' },
          phone: { type: 'string' },
          pincode: { type: 'string', example: '560001' },
        },
      },
      AdjustBody: {
        type: 'object',
        required: ['productId', 'change', 'reason'],
        properties: {
          productId: { type: 'integer' },
          change: { type: 'integer', example: -2 },
          reason: { type: 'string', example: 'damaged in storage' },
        },
      },
      PurchaseOrderBody: {
        type: 'object',
        required: ['supplierId', 'items'],
        properties: {
          supplierId: { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['productId', 'quantity', 'unitCostCents'],
              properties: {
                productId: { type: 'integer' },
                quantity: { type: 'integer' },
                unitCostCents: { type: 'integer' },
              },
            },
          },
        },
      },
      SalesOrderBody: {
        type: 'object',
        required: ['customerId', 'items'],
        properties: {
          customerId: { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['productId', 'quantity'],
              properties: { productId: { type: 'integer' }, quantity: { type: 'integer' } },
            },
          },
        },
      },
      StatusBody: {
        type: 'object',
        required: ['status'],
        properties: {
          status: { type: 'string', enum: ['pending', 'paid', 'shipped', 'delivered', 'cancelled'] },
        },
      },
      PaymentWebhook: {
        type: 'object',
        required: ['paymentId', 'orderId', 'status'],
        properties: {
          eventId: { type: 'string' },
          paymentId: { type: 'string' },
          orderId: { type: 'integer' },
          status: { type: 'string', enum: ['succeeded', 'failed'] },
        },
      },
    },
  },
  paths: {
    '/health': { get: op('System', 'Health check (database)', { public: true }) },

    '/auth/register': {
      post: op('Auth', 'Register (creates a staff user)', {
        public: true, requestBody: body(ref('RegisterBody')), responses: { 201: ok('Created'), 400: errors[400], 409: errors[409] },
      }),
    },
    '/auth/login': {
      post: op('Auth', 'Log in, returns a JWT', {
        public: true, requestBody: body(ref('Credentials')), responses: { 200: ok('Token'), 401: errors[401] },
      }),
    },
    '/auth/me': { get: op('Auth', 'Current user') },

    '/users': {
      get: op('Users', 'List users (admin)'),
      post: op('Users', 'Create user with any role (admin)', { requestBody: body(ref('UserBody')), responses: { 201: ok('Created') } }),
    },
    '/users/{id}': {
      patch: op('Users', 'Change role / deactivate (admin)', {
        parameters: [idParam],
        requestBody: body({ type: 'object', properties: { role: { type: 'string' }, is_active: { type: 'boolean' } } }),
      }),
    },

    '/products': {
      get: op('Products', 'List/search products (cached 30s)', {
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Search name or SKU' },
          { name: 'categoryId', in: 'query', schema: { type: 'integer' } },
          { name: 'includeInactive', in: 'query', schema: { type: 'string', enum: ['true', 'false'] } },
          ...pageParams,
        ],
      }),
      post: op('Products', 'Create product (manager/admin)', { requestBody: body(ref('ProductBody')), responses: { 201: ok('Created') } }),
    },
    '/products/{id}': {
      get: op('Products', 'Get product', { parameters: [idParam] }),
      patch: op('Products', 'Update product (manager/admin)', { parameters: [idParam], requestBody: body(ref('ProductBody')) }),
      delete: op('Products', 'Deactivate product (admin, soft delete)', { parameters: [idParam], responses: { 204: ok('Deactivated') } }),
    },
    '/products/{id}/price': {
      get: op('Products', 'Price in another currency (calls free Frankfurter API)', {
        parameters: [idParam, { name: 'currency', in: 'query', schema: { type: 'string', example: 'USD' } }],
      }),
    },
    '/categories': {
      get: op('Categories', 'List categories'),
      post: op('Categories', 'Create category (manager/admin)', {
        requestBody: body({ type: 'object', required: ['name'], properties: { name: { type: 'string' } } }),
        responses: { 201: ok('Created') },
      }),
    },

    '/suppliers': {
      get: op('Suppliers', 'List suppliers (manager/admin)', { parameters: pageParams }),
      post: op('Suppliers', 'Create supplier (manager/admin)', { requestBody: body(ref('SupplierBody')), responses: { 201: ok('Created') } }),
    },
    '/suppliers/{id}': {
      get: op('Suppliers', 'Get supplier', { parameters: [idParam] }),
      patch: op('Suppliers', 'Update supplier', { parameters: [idParam], requestBody: body(ref('SupplierBody')) }),
    },

    '/customers': {
      get: op('Customers', 'List customers', { parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }, ...pageParams] }),
      post: op('Customers', 'Create customer', { requestBody: body(ref('CustomerBody')), responses: { 201: ok('Created') } }),
    },
    '/customers/{id}': {
      get: op('Customers', 'Get customer', { parameters: [idParam] }),
      patch: op('Customers', 'Update customer', { parameters: [idParam], requestBody: body(ref('CustomerBody')) }),
    },

    '/inventory': { get: op('Inventory', 'Stock levels', { parameters: pageParams }) },
    '/inventory/low-stock': { get: op('Inventory', 'Products at/below reorder level') },
    '/inventory/{productId}/movements': {
      get: op('Inventory', 'Stock movement ledger for a product', {
        parameters: [{ name: 'productId', in: 'path', required: true, schema: { type: 'integer' } }, ...pageParams],
      }),
    },
    '/inventory/adjust': {
      post: op('Inventory', 'Manual stock adjustment (manager/admin)', { requestBody: body(ref('AdjustBody')) }),
    },

    '/purchase-orders': {
      get: op('Purchase Orders', 'List purchase orders (manager/admin)', {
        parameters: [{ name: 'status', in: 'query', schema: { type: 'string', enum: ['ordered', 'received', 'cancelled'] } }, ...pageParams],
      }),
      post: op('Purchase Orders', 'Create purchase order', { requestBody: body(ref('PurchaseOrderBody')), responses: { 201: ok('Created') } }),
    },
    '/purchase-orders/{id}': { get: op('Purchase Orders', 'Get purchase order', { parameters: [idParam] }) },
    '/purchase-orders/{id}/receive': {
      post: op('Purchase Orders', 'Receive goods: adds stock (once only)', { parameters: [idParam] }),
    },
    '/purchase-orders/{id}/cancel': { post: op('Purchase Orders', 'Cancel an open order', { parameters: [idParam] }) },

    '/sales-orders': {
      get: op('Sales Orders', 'List sales orders', {
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'customerId', in: 'query', schema: { type: 'integer' } },
          ...pageParams,
        ],
      }),
      post: op('Sales Orders', 'Create order (transactional stock reservation + starts payment)', {
        parameters: [
          { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' }, description: 'Same key twice returns the same order' },
        ],
        requestBody: body(ref('SalesOrderBody')),
        responses: { 201: ok('Order created'), 200: ok('Order already existed for this key') },
      }),
    },
    '/sales-orders/{id}': { get: op('Sales Orders', 'Get order with items', { parameters: [idParam] }) },
    '/sales-orders/{id}/pay': {
      post: op('Sales Orders', 'Start/retry payment for a pending order', { parameters: [idParam], responses: { 202: ok('Payment started') } }),
    },
    '/sales-orders/{id}/status': {
      patch: op('Sales Orders', 'Change status (manager/admin). cancelled restocks.', { parameters: [idParam], requestBody: body(ref('StatusBody')) }),
    },

    '/reports/sales': {
      get: op('Reports', 'Revenue totals + daily breakdown (cached 60s)', {
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string', example: '2026-01-01' } },
          { name: 'to', in: 'query', schema: { type: 'string', example: '2026-12-31' } },
        ],
      }),
    },
    '/reports/top-products': {
      get: op('Reports', 'Best sellers', {
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string' } },
          { name: 'to', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 5 } },
        ],
      }),
    },
    '/audit-logs': {
      get: op('Audit', 'Who changed what (admin)', {
        parameters: [
          { name: 'entity', in: 'query', schema: { type: 'string' } },
          { name: 'entityId', in: 'query', schema: { type: 'integer' } },
          ...pageParams,
        ],
      }),
    },
    '/webhooks/payments': {
      post: {
        tags: ['Webhooks'],
        summary: 'Payment result callback (HMAC signed, called by the payment service)',
        parameters: [{ name: 'x-signature', in: 'header', required: true, schema: { type: 'string' }, description: 'hex HMAC-SHA256 of raw body' }],
        requestBody: body(ref('PaymentWebhook')),
        responses: { 200: ok('Processed'), 401: errors[401] },
      },
    },
  },
};

module.exports = spec;
