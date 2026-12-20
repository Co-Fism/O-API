import test from 'node:test';
import assert from 'node:assert/strict';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { TokenRevocationService } from '../src/Shared/Security/TokenRevocation.service.ts';
import { UserService } from '../src/Modules/User/Application/Services/User.service.ts';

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
    ver: 1,
  };
  const currentToken = {
    sub: userId,
    jti,
    exp: Math.floor(Date.now() / 1000) + 120,
    ver: 2,
  };
  const versionKey = `auth:token-version:${userId}`;
  const jtiKey = `auth:revoked:jti:${jti}`;

  try {
    const initialVersion = await service.getCurrentVersion(userId);
    assert.ok(Number.isSafeInteger(initialVersion) && initialVersion > 0,
      'a missing Redis version key must be initialized with a non-zero random epoch');
    oldToken.ver = initialVersion;
    assert.equal(await service.isRevoked(oldToken), false);

    await service.revokeAllUserTokens(userId);
    const currentVersion = await service.getCurrentVersion(userId);
    assert.equal(currentVersion, initialVersion + 1);
    currentToken.ver = currentVersion;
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
  await redis.set(versionKey, '4');
  const originalEval = redis.eval.bind(redis);
  const ambiguousRedis = {
    async eval(script, numberOfKeys, ...args) {
      await originalEval(script, numberOfKeys, ...args);
      throw new Error('REDIS_TOKEN_VERSION_REPLY_LOST');
    },
    get: redis.get.bind(redis),
    mget: redis.mget.bind(redis),
    set: redis.set.bind(redis),
  };
  const service = new TokenRevocationService(ambiguousRedis);

  try {
    await assert.rejects(
      service.revokeAllUserTokens(userId),
      error => error.getStatus?.() === 503 && /REDIS_TOKEN_VERSION_REPLY_LOST/.test(error.message),
    );
    assert.equal(await redis.get(versionKey), '5', 'the atomic Redis mutation committed although its reply was lost');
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
    service.isRevoked({ sub: `phase8-disconnected-${randomUUID()}`, jti: randomUUID(), ver: 1 }),
    error => error.getStatus?.() === 503,
  );
  await assert.rejects(
    service.revokeAllUserTokens(`phase8-disconnected-${randomUUID()}`),
    error => error.getStatus?.() === 503,
  );
});

test('real Redis User session revocation deletes login challenges and advances the global token version', async () => {
  const redis = await connectRedis();
  const userId = `phase8-user-revoke-${randomUUID()}`;
  const challengeId = randomUUID();
  const challengeKey = `login_challenge:${challengeId}`;
  const challengeSetKey = `login_challenges_user:${userId}`;
  const versionKey = `auth:token-version:${userId}`;
  const auditLog = [];
  const service = Object.create(UserService.prototype);
  service.redis = redis;
  service.authSessionRedis = redis;
  service.tokenRevocation = new TokenRevocationService(redis);
  service.securityLogger = {
    tokensRevoked(event) { auditLog.push(event); },
  };

  try {
    await redis.set(challengeKey, userId, 'EX', 300);
    await redis.sadd(challengeSetKey, challengeId);
    await redis.expire(challengeSetKey, 300);

    await service.revokeUserSessions(userId, 'phase8-session-revocation', userId);

    assert.equal(await redis.get(challengeKey), null);
    assert.equal(await redis.scard(challengeSetKey), 0);
    const committedVersion = Number(await redis.get(versionKey));
    assert.ok(Number.isSafeInteger(committedVersion) && committedVersion > 0,
      'new session revocation must seed a non-zero version epoch');
    assert.equal(auditLog.length, 1);
    assert.equal(auditLog[0].scope, 'all');
  } finally {
    await redis.del(challengeKey, challengeSetKey, versionKey);
    await redis.quit();
  }
});

test('real Redis session cleanup plus a lost token-version reply leaves the result indeterminate but fail-closed', async () => {
  const redis = await connectRedis();
  const userId = `phase8-user-revoke-ambiguous-${randomUUID()}`;
  const challengeId = randomUUID();
  const challengeKey = `login_challenge:${challengeId}`;
  const challengeSetKey = `login_challenges_user:${userId}`;
  const versionKey = `auth:token-version:${userId}`;
  await redis.set(versionKey, '4');
  const originalEval = redis.eval.bind(redis);
  const ambiguousRedis = {
    async eval(script, numberOfKeys, ...args) {
      await originalEval(script, numberOfKeys, ...args);
      throw new Error('REDIS_USER_REVOCATION_REPLY_LOST');
    },
    get: redis.get.bind(redis),
    mget: redis.mget.bind(redis),
    set: redis.set.bind(redis),
  };
  const auditLog = [];
  const service = Object.create(UserService.prototype);
  service.redis = redis;
  service.authSessionRedis = redis;
  service.tokenRevocation = new TokenRevocationService(ambiguousRedis);
  service.securityLogger = {
    tokensRevoked(event) { auditLog.push(event); },
  };

  try {
    await redis.set(challengeKey, userId, 'EX', 300);
    await redis.sadd(challengeSetKey, challengeId);
    await redis.expire(challengeSetKey, 300);

    await assert.rejects(
      service.revokeUserSessions(userId, 'phase8-ambiguous-session-revocation', userId),
      error => error.getStatus?.() === 503 && /REDIS_USER_REVOCATION_REPLY_LOST/.test(error.message),
    );
    assert.equal(await redis.get(challengeKey), null);
    assert.equal(await redis.scard(challengeSetKey), 0);
    assert.equal(await redis.get(versionKey), '5', 'the atomic token-version mutation committed even though the reply was lost');
    assert.equal(auditLog.length, 0, 'do not emit a completed-revocation log for an indeterminate call');
  } finally {
    await redis.del(challengeKey, challengeSetKey, versionKey);
    await redis.quit();
  }
});
