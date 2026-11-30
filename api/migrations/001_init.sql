-- 001_init.sql : full schema for the Inventory & Order Management System
-- Money is always stored as integer minor units (paise/cents) to avoid float errors.

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  name          TEXT        NOT NULL,
  email         TEXT        NOT NULL UNIQUE,
  password_hash TEXT        NOT NULL,
  role          TEXT        NOT NULL CHECK (role IN ('admin', 'manager', 'staff')),
  is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id   SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE products (
  id            SERIAL PRIMARY KEY,
  sku           TEXT        NOT NULL UNIQUE,
  name          TEXT        NOT NULL,
  description   TEXT,
  category_id   INT REFERENCES categories(id),
  price_cents   INT         NOT NULL CHECK (price_cents >= 0),
  reorder_level INT         NOT NULL DEFAULT 5 CHECK (reorder_level >= 0),
  is_active     BOOLEAN     NOT NULL DEFAULT TRUE,   -- soft delete: old orders keep pointing at the product
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_name     ON products(lower(name));

-- Current stock. The CHECK makes it impossible for stock to go negative,
-- even if application code has a bug.
CREATE TABLE inventory (
  product_id INT PRIMARY KEY REFERENCES products(id),
  quantity   INT         NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ledger of every stock change (+ in, - out). Explains WHY the number is what it is.
CREATE TABLE stock_movements (
  id             SERIAL PRIMARY KEY,
  product_id     INT         NOT NULL REFERENCES products(id),
  change         INT         NOT NULL CHECK (change <> 0),
  reason         TEXT        NOT NULL,   -- purchase_receive | sale | sale_cancel | adjustment
  reference_type TEXT,                   -- purchase_order | sales_order
  reference_id   INT,
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_movements_product ON stock_movements(product_id, created_at DESC);

CREATE TABLE suppliers (
  id         SERIAL PRIMARY KEY,
  name       TEXT        NOT NULL,
  email      TEXT,
  phone      TEXT,
  is_active  BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE customers (
  id         SERIAL PRIMARY KEY,
  name       TEXT        NOT NULL,
  email      TEXT        UNIQUE,
  phone      TEXT,
  pincode    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE purchase_orders (
  id          SERIAL PRIMARY KEY,
  supplier_id INT         NOT NULL REFERENCES suppliers(id),
  status      TEXT        NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'received', 'cancelled')),
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_at TIMESTAMPTZ
);

CREATE TABLE purchase_order_items (
  id               SERIAL PRIMARY KEY,
  purchase_order_id INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id       INT NOT NULL REFERENCES products(id),
  quantity         INT NOT NULL CHECK (quantity > 0),
  unit_cost_cents  INT NOT NULL CHECK (unit_cost_cents >= 0)
);
CREATE INDEX idx_po_items_po ON purchase_order_items(purchase_order_id);

CREATE TABLE sales_orders (
  id              SERIAL PRIMARY KEY,
  customer_id     INT         NOT NULL REFERENCES customers(id),
  status          TEXT        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'paid', 'shipped', 'delivered', 'cancelled')),
  total_cents     INT         NOT NULL CHECK (total_cents >= 0),
  payment_id      TEXT,
  idempotency_key TEXT UNIQUE,           -- same key twice => same order, never a duplicate
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sales_orders_status   ON sales_orders(status);
CREATE INDEX idx_sales_orders_customer ON sales_orders(customer_id);
CREATE INDEX idx_sales_orders_created  ON sales_orders(created_at);

CREATE TABLE sales_order_items (
  id               SERIAL PRIMARY KEY,
  sales_order_id   INT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  product_id       INT NOT NULL REFERENCES products(id),
  quantity         INT NOT NULL CHECK (quantity > 0),
  unit_price_cents INT NOT NULL CHECK (unit_price_cents >= 0)  -- price frozen at time of sale
);
CREATE INDEX idx_so_items_order ON sales_order_items(sales_order_id);

CREATE TABLE audit_logs (
  id         SERIAL PRIMARY KEY,
  user_id    INT REFERENCES users(id),
  action     TEXT        NOT NULL,
  entity     TEXT        NOT NULL,
  entity_id  INT,
  details    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_entity ON audit_logs(entity, entity_id);
