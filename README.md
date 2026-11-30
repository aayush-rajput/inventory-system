# Inventory & Order Management System

A backend-heavy Node.js project: REST API + PostgreSQL + Redis + a mock payment service, fully containerised, tested and CI-ready. **Everything is free and open source - no paid APIs, no API keys.**

| Area | What you get |
|---|---|
| Management system | Products, categories, suppliers, customers, purchase orders (stock in), sales orders (stock out), users, reports, audit log |
| Database handling | PostgreSQL, SQL migrations, transactions, row locking, constraints, indexes, soft deletes, stock ledger |
| API calling | Outbound: mock payment service, Frankfurter currency API, SMTP (Mailpit), optional Discord webhook. Inbound: signed payment webhook. With timeouts, retries + backoff, idempotency keys, caching |
| Stand-out features | RBAC (admin/manager/staff), Swagger docs, Docker Compose, structured logging, central error handling, Zod validation, rate limiting, 38 automated tests incl. a concurrency test, GitHub Actions CI |

Read **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** to understand how it all fits together.

---

## 1. Run it (easiest: Docker)

Requires [Docker Desktop](https://www.docker.com/products/docker-desktop/) (free).

```bash
docker compose up --build
```

Wait until you see `API listening on :3000`. Then open:

| URL | What |
|---|---|
| http://localhost:3000/docs | **Swagger UI** - try every endpoint in the browser |
| http://localhost:8025 | **Mailpit** - inbox showing the emails the API sends |
| http://localhost:3000/health | Health check |

Demo users (created by the seed script):

| Role | Email | Password |
|---|---|---|
| admin | admin@example.com | Admin@123 |
| manager | manager@example.com | Manager@123 |
| staff | staff@example.com | Staff@123 |

Stop with `Ctrl+C`; `docker compose down -v` also deletes the database volume.

## 2. Run it without Docker (for development)

Requires Node 20+ and a PostgreSQL 14+ you can connect to (Redis is optional).

```bash
# one-time: create the databases
psql -U postgres -c "CREATE USER inventory WITH PASSWORD 'inventory' SUPERUSER;"
psql -U postgres -c "CREATE DATABASE inventory OWNER inventory;"
psql -U postgres -c "CREATE DATABASE inventory_test OWNER inventory;"

# terminal 1 - the API
cd api
cp ../.env.example .env
npm install
npm run migrate        # create tables
npm run seed           # demo data
npm run dev            # http://localhost:3000

# terminal 2 - the mock payment service
cd payment-mock
npm install
npm start              # http://localhost:4000
```

(Emails are only sent if `SMTP_HOST` points at a mail server; with Docker that is Mailpit. Without it, emails are silently skipped.)

## 3. Run the tests

```bash
cd api
npm test                 # needs the inventory_test database (see above)
npm test -- --coverage   # with a coverage report
npm run lint
```

Tests use a **real PostgreSQL database** (`TEST_DATABASE_URL`, default `inventory_test`) because the interesting behaviour - transactions, locks, constraints - only exists in a real database. Never point it at real data: tests wipe it.

## 4. Try the main flow (copy-paste)

```bash
# log in as staff
TOKEN=$(curl -s -X POST localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"email":"staff@example.com","password":"Staff@123"}' | jq -r .token)

# see products and stock
curl -s localhost:3000/products -H "authorization: Bearer $TOKEN" | jq

# place an order (the Idempotency-Key makes retries safe)
curl -s -X POST localhost:3000/sales-orders \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -H 'Idempotency-Key: my-first-order' \
  -d '{"customerId":1,"items":[{"productId":1,"quantity":2}]}' | jq

# ~1.5 seconds later the mock payment service calls our webhook:
curl -s localhost:3000/sales-orders/1 -H "authorization: Bearer $TOKEN" | jq .status
#  -> "paid"  (80% of the time)   or   "cancelled" with stock restored (20% fail rate)
```

Fun experiments:
- Run the same order command twice with the same `Idempotency-Key` -> same order, stock reduced once.
- Order 1000 of something -> `409 INSUFFICIENT_STOCK`.
- Log in as `staff` and call `GET /users` -> `403`.
- Call the webhook yourself with a wrong `x-signature` -> `401`.
- Set `PAYMENT_FAIL_RATE=1` (compose env) -> every payment fails and every order is cancelled and restocked.
- Order the "Limited Edition Mug" (stock 3, reorder level 2) -> a low-stock email appears in Mailpit.

`GET /products/1/price?currency=USD` calls the free Frankfurter exchange-rate API (needs internet; rates are cached for 1 hour).

## 5. Project layout

```
inventory-system/
├── docker-compose.yml          one command runs everything
├── .env.example
├── .github/workflows/ci.yml    lint + tests + docker build on every push
├── docs/ARCHITECTURE.md        diagrams + explanations (read this!)
├── api/                        the main backend
│   ├── migrations/001_init.sql the database schema
│   ├── src/
│   │   ├── server.js           starts the server, graceful shutdown
│   │   ├── app.js              builds the Express app (middleware order matters!)
│   │   ├── config.js db.js cache.js logger.js
│   │   ├── middleware/         auth (JWT) + RBAC, validation, errors, rate limits
│   │   ├── modules/            one folder per feature (routes + business logic)
│   │   │   ├── auth users products suppliers customers
│   │   │   ├── inventory purchaseOrders reports audit
│   │   │   ├── salesOrders/    <- the most important file: salesOrders.service.js
│   │   │   └── webhooks/       incoming payment results
│   │   ├── services/           outbound integrations: payment, currency, mail, notifier
│   │   ├── utils/              httpClient (retry/timeout), migrate, seed, errors, helpers
│   │   └── docs/openapi.js     Swagger/OpenAPI description
│   └── tests/                  auth, orders (+concurrency), webhook, unit tests
└── payment-mock/               tiny separate service pretending to be Stripe/Razorpay
```

## 6. Your learning path (suggested order)

1. **Run it with Docker** and click through `/docs`. Get a feel for what it does.
2. **Read `api/migrations/001_init.sql`.** Draw the tables on paper. Notice the `CHECK` constraints.
3. **Read `api/src/app.js`**, then follow one request: `routes -> validate -> authenticate -> authorize -> handler -> errorHandler`.
4. **Read `modules/salesOrders/salesOrders.service.js` slowly.** This is the core. Understand `FOR UPDATE`, the transaction and why locks are taken in sorted order.
5. **Read `tests/orders.test.js`** - especially the concurrency test. Then temporarily remove `FOR UPDATE` from the service and watch that test fail. That is the best way to *feel* why locking matters.
6. **Read `services/paymentClient.js`, `utils/httpClient.js` and `webhooks.routes.js`** for the API-calling side.
7. **Make changes** (ideas below), one at a time, adding a test for each.

## 7. Ideas to extend it (make it yours)

- Warehouses: inventory per warehouse + stock transfers between them.
- Returns/refunds flow (new statuses + restock rules).
- Background job queue (BullMQ + Redis) for emails and low-stock checks instead of fire-and-forget.
- Circuit breaker around the payment client.
- Refresh tokens + logout; password reset by email.
- CSV import/export of products.
- Pagination cursors instead of offsets; full-text search with `tsvector`.
- A tiny React/HTML frontend or a Postman/Bruno collection.
- Deploy free: Render/Railway/Fly.io (API + free Postgres), and show the live Swagger link on your resume.

## 8. Putting it on GitHub

```bash
git init && git add . && git commit -m "Inventory & order management system"
git branch -M main
git remote add origin https://github.com/<you>/inventory-system.git
git push -u origin main
```

Check the **Actions** tab: CI will lint, run all tests against a Postgres service container, and build both Docker images. Add the badge to the top of this README:
`![CI](https://github.com/<you>/inventory-system/actions/workflows/ci.yml/badge.svg)`

## 9. Known limits (be honest about these in interviews)

- Prices are in a single base currency (INR); `/price` only *converts for display*.
- Rate-limit counters are per-process (use a Redis store when running several API instances).
- The payment service is a mock: its payment records live in memory.
- Offset pagination and `ILIKE` search are simple, not built for millions of rows.
- If a payment succeeds *after* an order was manually cancelled, the webhook is ignored and a real system would need to trigger a refund.
