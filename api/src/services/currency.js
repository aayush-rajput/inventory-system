const config = require('../config');
const cache = require('../cache');
const { requestJson } = require('../utils/httpClient');
const { upstreamError } = require('../utils/errors');

/**
 * Convert an amount (minor units) between currencies using the free Frankfurter API (no key).
 * Rates are cached for 1 hour: fewer calls, faster responses, and we stay polite to the free API.
 */
async function convert(amountCents, from, to) {
  if (from === to) return { rate: 1, convertedCents: amountCents };

  const rate = await cache.remember(`fx:${from}:${to}`, 3600, async () => {
    const data = await requestJson(
      `${config.currencyApiUrl}/latest?base=${from}&symbols=${to}`,
      { retries: 2, timeoutMs: 4000 }
    );
    const value = data && data.rates && data.rates[to];
    if (!value) throw upstreamError('Currency API returned no rate', { from, to });
    return value;
  });

  return { rate, convertedCents: Math.round(amountCents * rate) };
}

module.exports = { convert };
