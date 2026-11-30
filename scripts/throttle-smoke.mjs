const baseUrl = (process.env.API_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const attempts = Number(process.env.THROTTLE_SMOKE_ATTEMPTS || 11);

if (!Number.isInteger(attempts) || attempts < 11) {
  throw new Error('THROTTLE_SMOKE_ATTEMPTS must be an integer >= 11.');
}

const responses = await Promise.all(
  Array.from({ length: attempts }, () =>
    fetch(`${baseUrl}/users/me`, {
      method: 'GET',
      headers: { 'cache-control': 'no-cache' },
    }),
  ),
);
const statuses = responses.map((response) => response.status);

if (!statuses.includes(429)) {
  console.error('Throttle smoke test failed: no HTTP 429 received.', statuses);
  process.exitCode = 1;
} else {
  console.log('Throttle smoke test passed: HTTP 429 observed.', statuses);
}
