const { api, resetDb, makeUser, auth, closeAll } = require('./helpers');

beforeEach(resetDb);
afterAll(closeAll);

describe('authentication', () => {
  test('register creates a staff user and returns a token', async () => {
    const res = await api()
      .post('/auth/register')
      .send({ name: 'Ravi', email: 'RAVI@example.com', password: 'Secret123' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'ravi@example.com', role: 'staff' });
    expect(res.body.token).toEqual(expect.any(String));
  });

  test('register rejects duplicate emails with 409', async () => {
    const body = { name: 'Ravi', email: 'ravi@example.com', password: 'Secret123' };
    await api().post('/auth/register').send(body);
    const res = await api().post('/auth/register').send(body);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('DUPLICATE');
  });

  test('login works and the wrong password gives 401', async () => {
    await makeUser('manager', 'm@test.dev');
    const good = await api().post('/auth/login').send({ email: 'm@test.dev', password: 'Password1!' });
    expect(good.status).toBe(200);
    const bad = await api().post('/auth/login').send({ email: 'm@test.dev', password: 'nope-nope-1' });
    expect(bad.status).toBe(401);
  });

  test('/auth/me needs a valid token', async () => {
    expect((await api().get('/auth/me')).status).toBe(401);
    expect((await api().get('/auth/me').set('Authorization', 'Bearer garbage')).status).toBe(401);
    const staff = await makeUser('staff');
    const res = await api().get('/auth/me').set(auth(staff));
    expect(res.body.user.role).toBe('staff');
  });

  test('a deactivated user is locked out immediately', async () => {
    const admin = await makeUser('admin');
    const staff = await makeUser('staff');
    await api().patch(`/users/${staff.id}`).set(auth(admin)).send({ is_active: false });
    const res = await api().get('/auth/me').set(auth(staff));
    expect(res.status).toBe(401);
  });
});

describe('role based access control', () => {
  test('staff cannot create products (403) but manager can (201)', async () => {
    const staff = await makeUser('staff');
    const manager = await makeUser('manager');
    const payload = { sku: 'A-1', name: 'Thing', priceCents: 500 };
    expect((await api().post('/products').set(auth(staff)).send(payload)).status).toBe(403);
    expect((await api().post('/products').set(auth(manager)).send(payload)).status).toBe(201);
  });

  test('only admin can manage users', async () => {
    const manager = await makeUser('manager');
    const admin = await makeUser('admin');
    expect((await api().get('/users').set(auth(manager))).status).toBe(403);
    expect((await api().get('/users').set(auth(admin))).status).toBe(200);
  });

  test('only admin can deactivate products', async () => {
    const manager = await makeUser('manager');
    const admin = await makeUser('admin');
    const p = await api().post('/products').set(auth(manager)).send({ sku: 'B-1', name: 'B', priceCents: 1 });
    expect((await api().delete(`/products/${p.body.id}`).set(auth(manager))).status).toBe(403);
    expect((await api().delete(`/products/${p.body.id}`).set(auth(admin))).status).toBe(204);
  });
});

describe('validation and errors', () => {
  test('bad input returns 400 with field details', async () => {
    const manager = await makeUser('manager');
    const res = await api().post('/products').set(auth(manager)).send({ sku: '', priceCents: -5 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
    expect(res.body.details.length).toBeGreaterThan(0);
  });

  test('malformed JSON returns 400 INVALID_JSON', async () => {
    const res = await api().post('/auth/login').set('content-type', 'application/json').send('{oops');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_JSON');
  });

  test('unknown route returns a JSON 404', async () => {
    const res = await api().get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('ROUTE_NOT_FOUND');
  });

  test('health and docs are reachable', async () => {
    expect((await api().get('/health')).body.status).toBe('ok');
    expect((await api().get('/openapi.json')).body.openapi).toMatch(/^3\./);
  });
});
