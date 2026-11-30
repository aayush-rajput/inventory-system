const { requestJson } = require('../src/utils/httpClient');
const currency = require('../src/services/currency');
const { assertTransition, TRANSITIONS } = require('../src/modules/salesOrders/salesOrders.service');
const { sign, verifySignature } = require('../src/services/paymentClient');
const { pool } = require('../src/db');
const cache = require('../src/cache');

afterEach(() => {
  jest.restoreAllMocks();
});
afterAll(async () => {
  await cache.close();
  await pool.end();
});

const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });

describe('requestJson (retry / timeout / backoff)', () => {
  test('retries 5xx responses and then succeeds', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(reply(503, {}))
      .mockResolvedValueOnce(reply(502, {}))
      .mockResolvedValueOnce(reply(200, { hello: 'world' }));
    const data = await requestJson('http://x.test', { baseDelayMs: 1 });
    expect(data).toEqual({ hello: 'world' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('does NOT retry 4xx errors', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(reply(400, { bad: true }));
    await expect(requestJson('http://x.test', { baseDelayMs: 1 })).rejects.toMatchObject({ status: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('gives up after the configured number of retries', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(requestJson('http://x.test', { retries: 2, baseDelayMs: 1 })).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 try + 2 retries
  });

  test('aborts a request that exceeds the timeout', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        })
    );
    await expect(requestJson('http://x.test', { timeoutMs: 20, retries: 0 })).rejects.toMatchObject({
      message: 'Upstream timed out',
    });
  });
});

describe('currency conversion', () => {
  test('converts using the API rate and caches it', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(reply(200, { rates: { USD: 0.012 } }));
    const first = await currency.convert(100000, 'INR', 'USD');
    expect(first).toEqual({ rate: 0.012, convertedCents: 1200 });
    await currency.convert(5000, 'INR', 'USD');
    expect(fetchMock).toHaveBeenCalledTimes(1); // second call served from cache
  });

  test('same currency needs no API call', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    expect(await currency.convert(500, 'INR', 'INR')).toEqual({ rate: 1, convertedCents: 500 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('order status rules', () => {
  test('allowed and forbidden transitions', () => {
    expect(() => assertTransition('pending', 'paid')).not.toThrow();
    expect(() => assertTransition('paid', 'shipped')).not.toThrow();
    expect(() => assertTransition('pending', 'delivered')).toThrow(/Cannot change order/);
    expect(() => assertTransition('cancelled', 'paid')).toThrow();
    expect(TRANSITIONS.delivered).toEqual([]);
  });
});

describe('webhook signatures', () => {
  test('verifySignature accepts only the exact HMAC', () => {
    const raw = Buffer.from('{"a":1}');
    expect(verifySignature(raw, sign(raw))).toBe(true);
    expect(verifySignature(raw, sign(Buffer.from('{"a":2}')))).toBe(false);
    expect(verifySignature(raw, 'zzzz')).toBe(false);
    expect(verifySignature(undefined, 'abcd')).toBe(false);
  });
});
