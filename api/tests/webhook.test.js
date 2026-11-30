jest.mock('../src/services/paymentClient', () => ({
  ...jest.requireActual('../src/services/paymentClient'),
  createPayment: jest.fn(async ({ orderId }) => ({ paymentId: `pay_${orderId}`, status: 'processing' })),
}));

const { api, resetDb, makeUser, makeProduct, makeCustomer, auth, closeAll } = require('./helpers');
const { sign } = require('../src/services/paymentClient');
const { query } = require('../src/db');

let manager;
let staff;
let product;
let orderId;

beforeEach(async () => {
  await resetDb();
  manager = await makeUser('manager');
  staff = await makeUser('staff');
  const customer = await makeCustomer(staff);
  product = await makeProduct(manager, { initialStock: 10 });
  const res = await api()
    .post('/sales-orders')
    .set(auth(staff))
    .send({ customerId: customer.id, items: [{ productId: product.id, quantity: 4 }] });
  orderId = res.body.id;
});
afterAll(closeAll);

const send = (payload, signature) => {
  const raw = JSON.stringify(payload);
  return api()
    .post('/webhooks/payments')
    .set('content-type', 'application/json')
    .set('x-signature', signature === undefined ? sign(raw) : signature)
    .send(raw);
};

const stock = async () =>
  (await query('SELECT quantity FROM inventory WHERE product_id = $1', [product.id])).rows[0].quantity;
const statusOf = async () =>
  (await query('SELECT status FROM sales_orders WHERE id = $1', [orderId])).rows[0].status;

describe('payment webhook', () => {
  test('rejects a missing or wrong signature', async () => {
    const payload = { paymentId: 'p1', orderId, status: 'succeeded' };
    expect((await send(payload, 'deadbeef')).status).toBe(401);
    expect((await send(payload, '')).status).toBe(401);
    expect(await statusOf()).toBe('pending');
  });

  test('rejects a body that was tampered with after signing', async () => {
    const signature = sign(JSON.stringify({ paymentId: 'p1', orderId, status: 'failed' }));
    const res = await send({ paymentId: 'p1', orderId, status: 'succeeded' }, signature);
    expect(res.status).toBe(401);
  });

  test('succeeded -> order becomes paid', async () => {
    const res = await send({ paymentId: 'p1', orderId, status: 'succeeded' });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('paid');
    expect(await statusOf()).toBe('paid');
    expect(await stock()).toBe(6);
  });

  test('failed -> order cancelled and stock restored', async () => {
    const res = await send({ paymentId: 'p1', orderId, status: 'failed' });
    expect(res.body.outcome).toBe('cancelled');
    expect(await statusOf()).toBe('cancelled');
    expect(await stock()).toBe(10);
  });

  test('duplicate delivery is harmless (idempotent)', async () => {
    await send({ paymentId: 'p1', orderId, status: 'failed' });
    const again = await send({ paymentId: 'p1', orderId, status: 'failed' });
    expect(again.status).toBe(200);
    expect(again.body.outcome).toBe('ignored');
    expect(await stock()).toBe(10); // restocked once, not twice
  });

  test('unknown order -> 404', async () => {
    const res = await send({ paymentId: 'p1', orderId: 9999, status: 'succeeded' });
    expect(res.status).toBe(404);
  });
});
