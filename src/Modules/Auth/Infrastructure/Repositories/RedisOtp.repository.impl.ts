import { createHash, createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import { IOtpRepository } from '../../Domain/Repositories/Otp.repository.interface.js';
import { Otp } from '../../Domain/Entities/Otp.entity.js';
import { OtpChannel } from '../../Domain/Enums/OtpChannel.enum.js';

function hashOtp(code: string): string {
    const secret = process.env.OTP_HASH_SECRET ?? process.env.JWT_SECRET;
    if (!secret) {
        throw new Error('OTP_HASH_SECRET (or JWT_SECRET fallback) must be configured before OTP can be used.');
    }
    return createHmac('sha256', secret).update(code).digest('hex');
}

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_SECONDS = 120;

const CONSUME_OTP_SCRIPT = `
local stored = redis.call('HGET', KEYS[1], 'codeHash')
if not stored then
    return {-1}
end

-- Failed attempts live inside this OTP record and are partitioned by source IP.
local attemptsField = 'attempts:' .. ARGV[4]
local attempts = tonumber(redis.call('HGET', KEYS[1], attemptsField) or '0')
if attempts >= tonumber(ARGV[3]) then
    return {0}
end

local supplied = ARGV[1]
local matched = 1
if string.len(stored) ~= 64 or string.len(supplied) ~= 64 then
    matched = 0
else
    for i = 1, 64 do
        if string.byte(stored, i) ~= string.byte(supplied, i) then
            matched = 0
        end
    end
end

if matched == 1 then
    local channel = redis.call('HGET', KEYS[1], 'channel')
    redis.call('DEL', KEYS[1])
    return {1, channel}
end

redis.call('HINCRBY', KEYS[1], attemptsField, 1)
return {0}
`;

@Injectable()
export class RedisOtpRepositoryImpl implements IOtpRepository {
    constructor(
        @Inject('REDIS_CLIENT')
        private readonly redis: Redis,
    ) {}

    async save(otp: Otp): Promise<void> {
        const key = `otp:${otp.getTarget()}`;
        const codeHash = hashOtp(otp.getCode());

        await this.redis
            .multi()
            .del(key)
            .hset(key, 'codeHash', codeHash, 'channel', otp.getChannel())
            .expire(key, OTP_TTL_SECONDS)
            .exec();
    }

    async consumeByTarget(target: string, code: string, clientIp: string): Promise<Otp | null> {
        const key = `otp:${target}`;
        const ipHash = createHash('sha256').update(clientIp || 'unknown').digest('hex');
        const codeHash = hashOtp(code);
        const result = await this.redis.eval(
            CONSUME_OTP_SCRIPT,
            1,
            key,
            codeHash,
            OTP_TTL_SECONDS,
            MAX_OTP_ATTEMPTS,
            ipHash,
        ) as Array<number | string>;

        if (!Array.isArray(result) || Number(result[0]) !== 1) return null;
        return Otp.create(target, code, result[1] as OtpChannel);
    }

    async deleteByTarget(target: string): Promise<void> {
        await this.redis.del(`otp:${target}`);
    }
}
