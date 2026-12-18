import test from 'node:test';
import assert from 'node:assert/strict';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { TokenRevocationService } from '../src/Shared/Security/TokenRevocation.service.ts';

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error('REDIS_URL is required; token revocation integration tests never silently skip.');

async function connectRedis() {
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  await redis.connect();
  return redis;
}

test('real Redis enforces global token-version revocation and individual jti revocation', async () => {
  const redis = await connectRedis();
  const userId = `phase8-${randomUUID()}`;
  const jti = randomUUID();
  const service = new TokenRevocationService(redis);
  const oldToken = {
    sub: userId,
    jti: randomUUID(),
    exp: Math.floor(Date.now() / 1000) + 120,
    ver: 0,
  };
  const currentToken = {
    sub: userId,
    jti,
    exp: Math.floor(Date.now() / 1000) + 120,
    ver: 1,
  };
  const versionKey = `auth:token-version:${userId}`;
  const jtiKey = `auth:revoked:jti:${jti}`;

  try {
    assert.equal(await service.getCurrentVersion(userId), 0);
    assert.equal(await service.isRevoked(oldToken), false);

    await service.revokeAllUserTokens(userId);
    assert.equal(await service.getCurrentVersion(userId), 1);
    assert.equal(await service.isRevoked(oldToken), true);
    assert.equal(await service.isRevoked(currentToken), false);

    await service.revokeToken(currentToken);
    assert.equal(await service.isRevoked(currentToken), true);
  } finally {
    await redis.del(versionKey, jtiKey);
    await redis.quit();
  }
});

test('real Redis command committed before a simulated lost reply is classified as indeterminate, not success', async () => {
  const redis = await connectRedis();
  const userId = `phase8-ambiguous-${randomUUID()}`;
  const versionKey = `auth:token-version:${userId}`;
  const originalIncr = redis.incr.bind(redis);
  const ambiguousRedis = {
    async incr(key) {
      await originalIncr(key);
      throw new Error('REDIS_TOKEN_VERSION_REPLY_LOST');
    },
    get: redis.get.bind(redis),
    mget: redis.mget.bind(redis),
    set: redis.set.bind(redis),
  };
  const service = new TokenRevocationService(ambiguousRedis);

  try {
    await assert.rejects(service.revokeAllUserTokens(userId), /REDIS_TOKEN_VERSION_REPLY_LOST/);
    assert.equal(await redis.get(versionKey), '1', 'the Redis mutation committed although its reply was lost');
  } finally {
    await redis.del(versionKey);
    await redis.quit();
  }
});

test('real Redis disconnect makes token validation fail closed and revocation fail visibly', async () => {
  const redis = await connectRedis();
  const service = new TokenRevocationService(redis);
  await redis.ping();
  redis.disconnect();

  await assert.rejects(
    service.isRevoked({ sub: `phase8-disconnected-${randomUUID()}`, jti: randomUUID(), ver: 0 }),
    error => error.getStatus?.() === 503,
  );
  await assert.rejects(
    service.revokeAllUserTokens(`phase8-disconnected-${randomUUID()}`),
  );
});
