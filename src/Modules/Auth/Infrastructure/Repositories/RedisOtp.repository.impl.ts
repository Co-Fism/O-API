import { createHmac } from 'node:crypto';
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
local raw = redis.call('GET', KEYS[1])
if not raw then
    return {-1}
end

local payload = cjson.decode(raw)
local stored = payload.codeHash or ''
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
    redis.call('DEL', KEYS[1], KEYS[2])
    return {1, payload.channel}
end

local attempts = redis.call('INCR', KEYS[2])
if attempts == 1 then
    redis.call('EXPIRE', KEYS[2], tonumber(ARGV[2]))
end
if attempts >= tonumber(ARGV[3]) then
    redis.call('DEL', KEYS[1])
end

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
        const attemptsKey = `otp_attempts:${otp.getTarget()}`;
        const codeHash = hashOtp(otp.getCode());
        const value = JSON.stringify({ codeHash, channel: otp.getChannel() });

        await this.redis
            .multi()
            .set(key, value, 'EX', OTP_TTL_SECONDS)
            .del(attemptsKey)
            .exec();
    }

    async consumeByTarget(target: string, code: string): Promise<Otp | null> {
        const key = `otp:${target}`;
        const attemptsKey = `otp_attempts:${target}`;
        const codeHash = hashOtp(code);
        const result = await this.redis.eval(
            CONSUME_OTP_SCRIPT,
            2,
            key,
            attemptsKey,
            codeHash,
            OTP_TTL_SECONDS,
            MAX_OTP_ATTEMPTS,
        ) as Array<number | string>;

        if (!Array.isArray(result) || Number(result[0]) !== 1) return null;
        return Otp.create(target, code, result[1] as OtpChannel);
    }

    async deleteByTarget(target: string): Promise<void> {
        await this.redis.del(`otp:${target}`, `otp_attempts:${target}`);
    }
}
