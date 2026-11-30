const { upstreamError } = require('./errors');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Resilient JSON HTTP call for talking to other services/APIs.
 *  - timeout       : never wait forever on a slow upstream
 *  - retries       : network errors, timeouts, 5xx and 429 are retried
 *  - backoff       : delay doubles each attempt (+ random jitter) so we don't hammer a struggling service
 *  - 4xx (not 429) : NOT retried, because retrying a bad request can't succeed
 */
async function requestJson(
  url,
  {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 3000,
    retries = 3,
    baseDelayMs = 200,
    retryOnStatus = (status) => status >= 500 || status === 429,
  } = {}
) {
  for (let attempt = 0; ; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let retryable;
    let error;

    try {
      const res = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      if (res.ok) return data;

      retryable = retryOnStatus(res.status);
      error = upstreamError(`Upstream responded with ${res.status}`, { url, status: res.status });
    } catch (err) {
      retryable = true; // network failure or timeout
      error = upstreamError(
        err.name === 'AbortError' ? 'Upstream timed out' : 'Upstream unreachable',
        { url, cause: err.message }
      );
    } finally {
      clearTimeout(timer);
    }

    if (!retryable || attempt >= retries) throw error;
    await sleep(baseDelayMs * 2 ** attempt + Math.random() * baseDelayMs);
  }
}

module.exports = { requestJson };
