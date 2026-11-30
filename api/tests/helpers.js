const request = require('supertest');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { pool, query } = require('../src/db');
const cache = require('../src/cache');

const app = createApp();
const api = () => request(app);

async function resetDb() {
  await query(`TRUNCATE audit_logs, stock_movements, sales_order_items, sales_orders,
    purchase_order_items, purchase_orders, inventory, products, categories, suppliers,
    customers, users RESTART IDENTITY CASCADE`);
  await cache.delByPrefix('');
}

/** Insert a user straight into the DB, log in through the real API, return { id, token }. */
async function makeUser(role, email = `${role}@test.dev`) {
  const hash = await bcrypt.hash('Password1!', 4);
  const { rows } = await query(
    'INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id',
    [role, email, hash, role]
  );
  const res = await api().post('/auth/login').send({ email, password: 'Password1!' });
  return { id: rows[0].id, token: res.body.token };
}

const auth = (user) => ({ Authorization: `Bearer ${user.token}` });

async function makeProduct(manager, overrides = {}) {
  const res = await api()
    .post('/products')
    .set(auth(manager))
    .send({ sku: `SKU-${Math.random().toString(36).slice(2, 8)}`, name: 'Test product', priceCents: 10000, initialStock: 10, ...overrides });
  return res.body;
}

async function makeCustomer(user) {
  const res = await api().post('/customers').set(auth(user)).send({ name: 'Test Customer', email: `c${Date.now()}${Math.random()}@t.dev` });
  return res.body;
}

const closeAll = async () => {
  await cache.close();
  await pool.end();
};

module.exports = { api, resetDb, makeUser, makeProduct, makeCustomer, auth, closeAll };
