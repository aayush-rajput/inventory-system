jest.mock('../src/services/paymentClient', () => ({
  ...jest.requireActual('../src/services/paymentClient'),
  createPayment: jest.fn(async ({ orderId }) => ({ paymentId: `pay_${orderId}`, status: 'processing' })),
}));

const { api, resetDb, makeUser, makeProduct, makeCustomer, auth, closeAll } = require('./helpers');
const { query } = require('../src/db');

let manager;
let staff;
let customer;

beforeEach(async () => {
  await resetDb();
  manager = await makeUser('manager');
  staff = await makeUser('staff');
  customer = await makeCustomer(staff);
});
afterAll(closeAll);

const stockOf = async (productId) =>
  (await query('SELECT quantity FROM inventory WHERE product_id = $1', [productId])).rows[0].quantity;

const order = (user, productId, quantity, headers = {}) =>
  api()
    .post('/sales-orders')
    .set({ ...auth(user), ...headers })
    .send({ customerId: customer.id, items: [{ productId, quantity }] });

describe('purchase orders', () => {
  test('receiving a purchase order adds stock exactly once', async () => {
    const product = await makeProduct(manager, { initialStock: 0 });
    const supplier = (await api().post('/suppliers').set(auth(manager)).send({ name: 'Acme' })).body;
    const po = await api()
      .post('/purchase-orders')
      .set(auth(manager))
      .send({ supplierId: supplier.id, items: [{ productId: product.id, quantity: 25, unitCostCents: 5000 }] });
    expect(po.status).toBe(201);

    const first = await api().post(`/purchase-orders/${po.body.id}/receive`).set(auth(manager));
    expect(first.status).toBe(200);
    expect(await stockOf(product.id)).toBe(25);

    const second = await api().post(`/purchase-orders/${po.body.id}/receive`).set(auth(manager));
    expect(second.status).toBe(409);
    expect(await stockOf(product.id)).toBe(25);
  });

  test('staff cannot create purchase orders', async () => {
    const res = await api().post('/purchase-orders').set(auth(staff)).send({ supplierId: 1, items: [] });
    expect(res.status).toBe(403);
  });
});

describe('sales orders', () => {
  test('creating an order reduces stock, freezes price, and records a movement', async () => {
    const product = await makeProduct(manager, { priceCents: 25000, initialStock: 10 });
    const res = await order(staff, product.id, 3);

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');
    expect(res.body.total_cents).toBe(75000);
    expect(res.body.payment_id).toBe(`pay_${res.body.id}`);
    expect(await stockOf(product.id)).toBe(7);

    const moves = await query(`SELECT change, reason FROM stock_movements WHERE reference_id = $1`, [res.body.id]);
    expect(moves.rows).toEqual([{ change: -3, reason: 'sale' }]);

    // changing the product price later must not change the old order
    await api().patch(`/products/${product.id}`).set(auth(manager)).send({ priceCents: 99999 });
    const again = await api().get(`/sales-orders/${res.body.id}`).set(auth(staff));
    expect(again.body.items[0].unit_price_cents).toBe(25000);
  });

  test('insufficient stock gives 409 and changes nothing (rollback)', async () => {
    const a = await makeProduct(manager, { initialStock: 5 });
    const b = await makeProduct(manager, { initialStock: 1 });
    const res = await api()
      .post('/sales-orders')
      .set(auth(staff))
      .send({ customerId: customer.id, items: [{ productId: a.id, quantity: 2 }, { productId: b.id, quantity: 2 }] });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(a.id)).toBe(5); // product A untouched even though it had enough stock
    expect((await query('SELECT COUNT(*)::int AS n FROM sales_orders')).rows[0].n).toBe(0);
  });

  test('the same Idempotency-Key never creates two orders', async () => {
    const product = await makeProduct(manager, { initialStock: 10 });
    const first = await order(staff, product.id, 2, { 'Idempotency-Key': 'abc-123' });
    const second = await order(staff, product.id, 2, { 'Idempotency-Key': 'abc-123' });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(await stockOf(product.id)).toBe(8); // reduced once, not twice
  });

  test('CONCURRENCY: 10 buyers race for the last unit -> exactly one wins', async () => {
    const product = await makeProduct(manager, { initialStock: 1 });
    const results = await Promise.all(Array.from({ length: 10 }, () => order(staff, product.id, 1)));

    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);
    expect(await stockOf(product.id)).toBe(0); // never negative, never oversold
  });

  test('cancelling restocks; illegal transitions are rejected', async () => {
    const product = await makeProduct(manager, { initialStock: 10 });
    const o = (await order(staff, product.id, 4)).body;
    expect(await stockOf(product.id)).toBe(6);

    // staff may not change status
    expect((await api().patch(`/sales-orders/${o.id}/status`).set(auth(staff)).send({ status: 'paid' })).status).toBe(403);
    // pending -> shipped is not allowed
    const bad = await api().patch(`/sales-orders/${o.id}/status`).set(auth(manager)).send({ status: 'shipped' });
    expect(bad.status).toBe(409);
    expect(bad.body.error).toBe('INVALID_TRANSITION');

    const cancelled = await api().patch(`/sales-orders/${o.id}/status`).set(auth(manager)).send({ status: 'cancelled' });
    expect(cancelled.body.status).toBe('cancelled');
    expect(await stockOf(product.id)).toBe(10);

    // cancelled orders are final
    const again = await api().patch(`/sales-orders/${o.id}/status`).set(auth(manager)).send({ status: 'paid' });
    expect(again.status).toBe(409);
  });

  test('full happy path: pending -> paid -> shipped -> delivered', async () => {
    const product = await makeProduct(manager, { initialStock: 10 });
    const o = (await order(staff, product.id, 1)).body;
    for (const status of ['paid', 'shipped', 'delivered']) {
      const res = await api().patch(`/sales-orders/${o.id}/status`).set(auth(manager)).send({ status });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe(status);
    }
  });

  test('inactive products cannot be sold', async () => {
    const admin = await makeUser('admin');
    const product = await makeProduct(manager);
    await api().delete(`/products/${product.id}`).set(auth(admin));
    const res = await order(staff, product.id, 1);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('PRODUCT_INACTIVE');
  });

  test('low-stock list and reports reflect sales', async () => {
    const product = await makeProduct(manager, { initialStock: 6, reorderLevel: 5, priceCents: 1000 });
    const o = (await order(staff, product.id, 2)).body;
    await api().patch(`/sales-orders/${o.id}/status`).set(auth(manager)).send({ status: 'paid' });

    const low = await api().get('/inventory/low-stock').set(auth(staff));
    expect(low.body.data.map((r) => r.product_id)).toContain(product.id);

    const report = await api().get('/reports/sales').set(auth(manager));
    expect(report.body.orders).toBe(1);
    expect(report.body.revenue_cents).toBe(2000);
    expect((await api().get('/reports/sales').set(auth(staff))).status).toBe(403);
  });

  test('product list cache is invalidated when stock changes', async () => {
    const product = await makeProduct(manager, { initialStock: 10 });
    const before = await api().get('/products').set(auth(staff));
    expect(before.body.data[0].quantity).toBe(10);
    await order(staff, product.id, 3);
    const after = await api().get('/products').set(auth(staff));
    expect(after.body.data[0].quantity).toBe(7);
  });

  test('manual adjustment cannot make stock negative', async () => {
    const product = await makeProduct(manager, { initialStock: 2 });
    const res = await api().post('/inventory/adjust').set(auth(manager)).send({ productId: product.id, change: -5, reason: 'oops' });
    expect(res.status).toBe(409);
    expect(await stockOf(product.id)).toBe(2);
  });
});
