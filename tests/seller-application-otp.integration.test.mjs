import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { UnauthorizedException } from '@nestjs/common';
import { SellerApplicationService } from '../src/Modules/User/SellerApplication/Application/Services/SellerApplication.service.ts';

process.env.OTP_HASH_SECRET ??= 'seller-application-otp-integration-test-secret';
const redisUrl = process.env.REDIS_URL;
const enabled = Boolean(redisUrl);

function serviceWithRedis(redis) {
  const service = Object.create(SellerApplicationService.prototype);
  service.redis = redis;
  return service;
}

function otpHash(purpose, applicationId, userId, target, code) {
  const secret = process.env.OTP_HASH_SECRET ?? process.env.JWT_SECRET;
  assert.ok(secret, 'OTP_HASH_SECRET or JWT_SECRET must be set for OTP integration tests');
  return createHmac('sha256', secret)
    .update([purpose, applicationId, userId, target, code].join(':'))
    .digest('hex');
}

async function createChallenge(redis, { userId, applicationId, target, code, purpose = 'CONTACT_VERIFICATION', ttl = 30 }) {
  const requestId = randomUUID();
  const key = 'seller-application:otp:' + requestId;
  await redis.hset(key, {
    userId,
    applicationId,
    target,
    channel: 'EMAIL',
    purpose,
    hash: otpHash(purpose, applicationId, userId, target, code),
    attempts: '0',
  });
  await redis.expire(key, ttl);
  return { requestId, key };
}

test('Seller Application OTP is bound to owner/application, single-use and brute-force resistant', {
  skip: !enabled,
  timeout: 20000,
}, async (t) => {
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 5000 });
  const service = serviceWithRedis(redis);
  const userId = '64b000000000000000000021';
  const otherUserId = '64b000000000000000000022';
  const applicationId = '64b000000000000000000031';
  const code = '482915';

  try {
    await redis.ping();

    await t.test('challenge cannot be used by another user or another application', async () => {
      const challenge = await createChallenge(redis, { userId, applicationId, target: 'owner@example.test', code });
      await assert.rejects(
        () => service.consumeOtp(otherUserId, applicationId, challenge.requestId, code, 'CONTACT_VERIFICATION'),
        UnauthorizedException,
      );
      await assert.rejects(
        () => service.consumeOtp(userId, '64b000000000000000000032', challenge.requestId, code, 'CONTACT_VERIFICATION'),
        UnauthorizedException,
      );
      const proof = await service.consumeOtp(userId, applicationId, challenge.requestId, code, 'CONTACT_VERIFICATION');
      assert.deepEqual(proof, { channel: 'EMAIL', target: 'owner@example.test' });
    });

    await t.test('contact and activation challenges cannot be exchanged across purposes', async () => {
      const activationChallenge = await createChallenge(redis, {
        userId, applicationId, target: 'owner@example.test', code, purpose: 'SELLER_ACTIVATION',
      });
      await assert.rejects(
        () => service.consumeOtp(userId, applicationId, activationChallenge.requestId, code, 'CONTACT_VERIFICATION'),
        UnauthorizedException,
      );
      const activationProof = await service.consumeOtp(userId, applicationId, activationChallenge.requestId, code, 'SELLER_ACTIVATION');
      assert.deepEqual(activationProof, { channel: 'EMAIL', target: 'owner@example.test' });
    });

    await t.test('parallel replay of one valid challenge succeeds exactly once', async () => {
      const challenge = await createChallenge(redis, { userId, applicationId, target: 'owner@example.test', code });
      const results = await Promise.allSettled([
        service.consumeOtp(userId, applicationId, challenge.requestId, code, 'CONTACT_VERIFICATION'),
        service.consumeOtp(userId, applicationId, challenge.requestId, code, 'CONTACT_VERIFICATION'),
      ]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(results.filter(result => result.status === 'rejected' && result.reason instanceof UnauthorizedException).length, 1);
      assert.equal(await redis.exists(challenge.key), 0, 'successful consumption must delete the challenge');
    });

    await t.test('five invalid attempts permanently consume the challenge', async () => {
      const challenge = await createChallenge(redis, { userId, applicationId, target: 'owner@example.test', code });
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await assert.rejects(
          () => service.consumeOtp(userId, applicationId, challenge.requestId, '000000', 'CONTACT_VERIFICATION'),
          UnauthorizedException,
        );
      }
      assert.equal(await redis.exists(challenge.key), 0);
      await assert.rejects(
        () => service.consumeOtp(userId, applicationId, challenge.requestId, code, 'CONTACT_VERIFICATION'),
        UnauthorizedException,
      );
    });

    await t.test('expired challenge cannot be consumed', async () => {
      const challenge = await createChallenge(redis, { userId, applicationId, target: 'owner@example.test', code, ttl: 1 });
      await new Promise(resolve => setTimeout(resolve, 1200));
      await assert.rejects(
        () => service.consumeOtp(userId, applicationId, challenge.requestId, code, 'CONTACT_VERIFICATION'),
        UnauthorizedException,
      );
    });
  } finally {
    await redis.quit();
  }
});
