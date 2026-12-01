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
local storedTarget = redis.call('HGET', KEYS[1], 'target')
if not storedTarget or storedTarget ~= ARGV[1] then
    return {-1}
end

local stored = redis.call('HGET', KEYS[1], 'codeHash')
if not stored then
    return {-1}
end

local attempts = tonumber(redis.call('HGET', KEYS[1], 'attempts') or '0')
if attempts >= tonumber(ARGV[3]) then
    return {0}
end

local supplied = ARGV[2]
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

redis.call('HINCRBY', KEYS[1], 'attempts', 1)
return {0}
`;

@Injectable()
export class RedisOtpRepositoryImpl implements IOtpRepository {
    constructor(
        @Inject('REDIS_CLIENT')
        private readonly redis: Redis,
    ) {}

    async save(otp: Otp, requestId: string): Promise<void> {
        const key = `otp_request:${requestId}`;
        const codeHash = hashOtp(otp.getCode());

        await this.redis
            .multi()
            .del(key)
            .hset(
                key,
                'target', otp.getTarget(),
                'codeHash', codeHash,
                'channel', otp.getChannel(),
                'attempts', '0',
            )
            .expire(key, OTP_TTL_SECONDS)
            .exec();
    }

    async consumeByRequest(requestId: string, target: string, code: string): Promise<Otp | null> {
        const key = `otp_request:${requestId}`;
        const result = await this.redis.eval(
            CONSUME_OTP_SCRIPT,
            1,
            key,
            target,
            hashOtp(code),
            MAX_OTP_ATTEMPTS,
        ) as Array<number | string>;

        if (!Array.isArray(result) || Number(result[0]) !== 1) return null;
        return Otp.create(target, code, result[1] as OtpChannel);
    }

    async deleteByRequest(requestId: string): Promise<void> {
        await this.redis.del(`otp_request:${requestId}`);
    }
}
