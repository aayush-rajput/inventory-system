const bcrypt = require('bcryptjs');
const config = require('../config');
const { pool, query } = require('../db');

/** Demo data so the API is usable right after start-up. Safe to run repeatedly. */
async function seed() {
  const users = [
    ['Admin', 'admin@example.com', 'Admin@123', 'admin'],
    ['Manager', 'manager@example.com', 'Manager@123', 'manager'],
    ['Staff', 'staff@example.com', 'Staff@123', 'staff'],
  ];
  for (const [name, email, password, role] of users) {
    const hash = await bcrypt.hash(password, config.bcryptRounds);
    await query(
      `INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,$4)
       ON CONFLICT (email) DO NOTHING`,
      [name, email, hash, role]
    );
  }

  for (const name of ['Electronics', 'Stationery', 'Home']) {
    await query('INSERT INTO categories (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]);
  }

  // [sku, name, category, price in paise, reorder level, starting stock]
  const products = [
    ['EL-001', 'USB-C Cable 1m', 'Electronics', 19900, 10, 100],
    ['EL-002', 'Wireless Mouse', 'Electronics', 69900, 5, 40],
    ['EL-003', 'Bluetooth Speaker', 'Electronics', 249900, 5, 15],
    ['ST-001', 'A4 Notebook (200 pages)', 'Stationery', 12000, 20, 200],
    ['ST-002', 'Gel Pen Pack of 10', 'Stationery', 15000, 20, 150],
    ['HM-001', 'Steel Water Bottle 1L', 'Home', 39900, 8, 60],
    ['HM-002', 'LED Desk Lamp', 'Home', 89900, 5, 25],
    ['HM-003', 'Limited Edition Mug', 'Home', 29900, 2, 3],
  ];
  for (const [sku, name, category, price, reorder, stock] of products) {
    const { rows } = await query(
      `INSERT INTO products (sku, name, category_id, price_cents, reorder_level)
       VALUES ($1,$2,(SELECT id FROM categories WHERE name=$3),$4,$5)
       ON CONFLICT (sku) DO NOTHING RETURNING id`,
      [sku, name, category, price, reorder]
    );
    if (rows[0]) {
      await query('INSERT INTO inventory (product_id, quantity) VALUES ($1,$2)', [rows[0].id, stock]);
      await query(
        `INSERT INTO stock_movements (product_id, change, reason) VALUES ($1,$2,'adjustment')`,
        [rows[0].id, stock]
      );
    }
  }

  const sup = await query(`SELECT 1 FROM suppliers WHERE name = 'Acme Wholesale'`);
  if (!sup.rowCount) {
    await query(`INSERT INTO suppliers (name, email, phone) VALUES ('Acme Wholesale','sales@acme.example','9999900000')`);
  }
  await query(
    `INSERT INTO customers (name, email, phone, pincode) VALUES ('Asha Sharma','asha@example.com','9876543210','560001')
     ON CONFLICT (email) DO NOTHING`
  );
  console.log('seed complete (admin@example.com / Admin@123, manager@example.com / Manager@123, staff@example.com / Staff@123)');
}

if (require.main === module) {
  seed()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}

module.exports = { seed };
