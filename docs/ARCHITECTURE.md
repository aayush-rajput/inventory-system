# Architecture & How It Works

## 1. The big picture

```mermaid
flowchart LR
    Client["Client<br/>(Swagger UI / curl / future frontend)"]
    subgraph API["API service (Node + Express)"]
      direction TB
      MW["Middleware<br/>logging · rate limit · JWT auth · RBAC · validation"]
      MOD["Feature modules<br/>products · inventory · purchase & sales orders · reports"]
      SVC["Outbound services<br/>payment client · currency · mailer · notifier"]
      MW --> MOD --> SVC
    end
    DB[("PostgreSQL<br/>source of truth")]
    RD[("Redis<br/>cache")]
    PAY["payment-mock<br/>(fake Stripe)"]
    FX["Frankfurter API<br/>(free exchange rates)"]
    MAIL["Mailpit<br/>(fake SMTP inbox)"]
    DC["Discord webhook<br/>(optional)"]

    Client -->|HTTP + JWT| MW
    MOD <-->|SQL, transactions| DB
    MOD <-->|cache get/set| RD
    SVC -->|1. create payment| PAY
    PAY -->|2. signed webhook| MW
    SVC --> FX
    SVC --> MAIL
    SVC --> DC
```

Two deployable services (`api`, `payment-mock`) and three infrastructure pieces (PostgreSQL, Redis, Mailpit), all started by `docker-compose.yml`.

**Why this shape?**
- **PostgreSQL is the single source of truth.** Money and stock are too important for anything else. Redis only holds *copies* that can be thrown away.
- **The payment provider is a separate service**, just like Stripe would be. That forces you to deal with the real-world problems of integrating with someone else's system: network failures, retries, duplicate delivery, and verifying that incoming calls are genuine.

## 2. Layers inside the API

```
HTTP request
   │
   ▼
app.js middleware chain:  helmet → cors → request-id logger → JSON parser (keeps raw body) → rate limiter
   │
   ▼
module router (e.g. salesOrders.routes.js)
   │   validate(zod)        → rejects bad input with 400 before any logic runs
   │   authenticate         → verifies JWT, checks the user is still active
   │   authorize(roles)     → RBAC: 403 if role not allowed
   ▼
handler / service           → business rules + SQL (inside transactions where needed)
   │
   ▼
errorHandler                → every error becomes { error, message, details, requestId }
```

Rule of thumb used throughout: **routes translate HTTP <-> function calls; services contain the rules.** `salesOrders.service.js` knows nothing about Express, which makes it easy to test and reason about.

## 3. The database

```mermaid
erDiagram
    users ||--o{ sales_orders : creates
    customers ||--o{ sales_orders : places
    sales_orders ||--|{ sales_order_items : contains
    products ||--o{ sales_order_items : "sold as"
    categories ||--o{ products : groups
    products ||--|| inventory : "current stock"
    products ||--o{ stock_movements : "ledger"
    suppliers ||--o{ purchase_orders : receives
    purchase_orders ||--|{ purchase_order_items : contains
    products ||--o{ purchase_order_items : "bought as"
    users ||--o{ audit_logs : "acts"
```

Design decisions worth knowing (and explaining in an interview):

| Decision | Why |
|---|---|
| Money as integer `*_cents` (paise) | Floating point can't represent 0.1 exactly. Integers never drift. |
| `inventory.quantity CHECK (quantity >= 0)` | Last line of defence: even a buggy code path cannot oversell. |
| `stock_movements` ledger | The `inventory` table says *how many*; the ledger says *why*. Every + and - has a reason, a reference and a user. Auditing and debugging become easy. |
| `sales_order_items.unit_price_cents` | Price is copied at the time of sale. Changing a product's price later must not rewrite history. |
| Soft delete (`products.is_active`) | Old orders still reference the product, so rows can't just disappear. |
| `sales_orders.idempotency_key UNIQUE` | The database itself guarantees "same key => same order". |
| Indexes on `status`, `customer_id`, `created_at`, `product_id` | The columns used in `WHERE`, `JOIN` and `ORDER BY`. |
| `audit_logs` written **inside** the transaction | The log and the change commit or roll back together, so they can never disagree. |

## 4. The most important flow: placing an order

```mermaid
sequenceDiagram
    participant C as Client (staff)
    participant A as API
    participant D as PostgreSQL
    participant P as payment-mock
    participant M as Mailpit

    C->>A: POST /sales-orders (Idempotency-Key)
    A->>D: BEGIN
    A->>D: SELECT ... FOR UPDATE (lock stock rows, sorted by product id)
    A->>D: stock enough? insert order + items, reduce stock, write movements + audit
    A->>D: COMMIT
    Note over A,D: from here on, failures can no longer undo the order
    A-->>M: low-stock alert (best effort)
    A->>P: POST /payments (Idempotency-Key: order-ID) — retries with backoff
    P-->>A: 201 { paymentId, status: processing }
    A-->>C: 201 order (status: pending)
    Note over P: ~1.5 s later
    P->>A: POST /webhooks/payments + x-signature (HMAC)
    A->>A: verify signature on the RAW body
    A->>D: BEGIN; lock order; pending → paid (or cancel + restock); COMMIT
    A-->>M: "payment received" email
    A-->>P: 200
```

### 4a. Why `FOR UPDATE`? (concurrency)

Imagine 1 unit left and two buyers click at the same instant:

```
WITHOUT locking                         WITH SELECT ... FOR UPDATE
A: read stock = 1                       A: lock row, read stock = 1
B: read stock = 1                       B: tries to lock row ... WAITS
A: stock = 1 - 1 = 0, sell              A: stock = 0, sell, COMMIT (lock released)
B: stock = 1 - 1 = 0, sell  ← OVERSOLD  B: gets the lock, re-reads stock = 0 → 409 INSUFFICIENT_STOCK
```

`tests/orders.test.js` fires 10 simultaneous orders for the last unit and asserts exactly one succeeds. Try removing `FOR UPDATE` and re-running the test to see it fail.

**Deadlock avoidance:** if order X locks product 1 then 2, while order Y locks 2 then 1, both wait forever. We always lock in ascending product-id order, so this can't happen.

### 4b. Why is payment started *after* the commit?

A network call to another company must never happen while you hold database locks: it would block every other buyer for as long as the call takes, and if it failed you'd have to undo a database change you can't easily undo. So: commit the order first (`pending`), then talk to the payment provider. If that call fails, the order simply stays `pending` and `POST /sales-orders/:id/pay` can retry it.

### 4c. Idempotency (safe retries), in two places

1. **Client -> us:** `Idempotency-Key` header on `POST /sales-orders`. If the client's connection drops and it retries, it gets the same order, not a second one. Two *simultaneous* requests with the same key are caught by the `UNIQUE` constraint.
2. **Us -> payment service:** `Idempotency-Key: order-<id>`. If our request times out and `httpClient` retries, the payment service returns the existing payment instead of charging twice.
3. **Webhook handler:** only acts when the order is still `pending`; duplicates are acknowledged and ignored.

## 5. Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: order created, stock reserved
    pending --> paid: webhook succeeded / manager marks paid
    pending --> cancelled: webhook failed / manual (stock restored)
    paid --> shipped
    paid --> cancelled: refund path (stock restored)
    shipped --> delivered
    delivered --> [*]
    cancelled --> [*]
```

Any other jump (e.g. `pending -> delivered`) returns `409 INVALID_TRANSITION`. The rules live in one object: `TRANSITIONS` in `salesOrders.service.js`.

## 6. Security

| Concern | How it's handled |
|---|---|
| Passwords | bcrypt hashes, never stored or logged in plain text |
| Login | JWT (1h). Same error for unknown email and wrong password. Login/register rate-limited to 10/min |
| Deactivated users | `authenticate` re-checks `is_active` in the DB on every request, so a ban is immediate |
| Authorization (RBAC) | `authorize('admin','manager')` middleware per route; admin-only user management; public sign-up can only create `staff` |
| Input | Every body/query/param validated by Zod; SQL always uses parameters (`$1, $2`) - no string concatenation of user input, so no SQL injection |
| Webhooks | HMAC-SHA256 over the raw body with a shared secret, compared with `timingSafeEqual` |
| Headers | `helmet` |
| Secrets | From environment variables; the app refuses to start in production with the default JWT secret |

Roles:

| Capability | staff | manager | admin |
|---|:-:|:-:|:-:|
| View products, stock, customers, orders | ✅ | ✅ | ✅ |
| Create customers, place sales orders | ✅ | ✅ | ✅ |
| Create/edit products, suppliers, purchase orders, adjust stock, change order status, reports | ❌ | ✅ | ✅ |
| Deactivate products, manage users, read audit log | ❌ | ❌ | ✅ |

## 7. Resilience for API calling (`utils/httpClient.js`)

| Technique | What it protects against |
|---|---|
| **Timeout** (AbortController) | A slow upstream hanging your request forever |
| **Retry** on network error / 5xx / 429 | Temporary glitches |
| **Exponential backoff + jitter** (200ms, 400ms, 800ms... plus randomness) | Hammering a service that is already struggling |
| **No retry on 4xx** | A bad request will never succeed, retrying just wastes time |
| **Idempotency keys** | Retries causing duplicate side effects |
| **Cache (1h) for exchange rates** | Calling a free API on every request |
| **Best-effort side effects** (email, Discord) | A broken mail server taking down order creation |
| **Clean 502 `UPSTREAM_ERROR`** | Leaking stack traces; clients get a clear, consistent error |

## 8. Caching (`cache.js`)

- Product lists are cached for 30 s; reports for 60 s; exchange rates for 1 h.
- **Invalidation:** every operation that changes products or stock calls `cache.delByPrefix('products:')` (and `'reports:'`). Test `product list cache is invalidated when stock changes` proves it.
- If `REDIS_URL` is empty, an in-memory Map is used. If Redis goes down, the cache silently steps aside and the database answers. The cache can never be the reason a request fails.

## 9. Observability & errors

- **Logging:** `pino` writes JSON logs; every request gets an id (honours an incoming `X-Request-Id`), returned in the `x-request-id` header and in error bodies, so a user's error report can be matched to a log line. `Authorization` headers are redacted.
- **Errors:** one handler maps everything to `{ error, message, details, requestId }`: `AppError` (our own), Zod validation errors (400), bad JSON (400), and PostgreSQL error codes (unique -> 409, foreign key -> 409, check -> 409). Unknown errors become a generic 500 - details go to the log, not to the client.

## 10. Testing strategy

| File | Kind | What it proves |
|---|---|---|
| `tests/unit.test.js` | Unit | Retry/timeout/backoff logic, currency conversion + caching, status-transition rules, signature check |
| `tests/auth.test.js` | Integration | Register/login, RBAC 401/403, validation 400, JSON errors, deactivated user lockout |
| `tests/orders.test.js` | Integration | Stock changes, price freezing, rollback on partial failure, idempotency, **10-way concurrency**, cancel + restock, state machine, reports, cache invalidation |
| `tests/webhook.test.js` | Integration | Signature rejection, tampering, paid/cancelled outcomes, duplicate delivery |

Integration tests use real HTTP calls (Supertest) against a real PostgreSQL test database. Only the outgoing payment call is mocked.

## 11. CI (GitHub Actions)

On every push and pull request: install -> lint -> start a Postgres service container -> run migrations -> run all tests with coverage -> build both Docker images. A red X stops bad code from being merged.

## 12. Questions you should be able to answer after studying this project

1. How do you stop two customers buying the last item? *(row lock inside a transaction + CHECK constraint)*
2. What is a transaction, and what happens if step 3 of 5 fails? *(everything rolls back)*
3. Why store the price on the order item?
4. What is idempotency and where did you use it?
5. Why does the payment call happen after the commit?
6. How do you know a webhook is real? *(HMAC over raw body)*
7. What does your retry logic retry - and what does it deliberately not retry?
8. How does RBAC work in your API? JWT vs session?
9. What is cache invalidation and where do you do it?
10. How would you scale this to several API servers? *(stateless API already; move rate-limit counters to Redis; DB connection pooling; read replicas for reports; queue for emails)*
