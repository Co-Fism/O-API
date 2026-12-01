import { Otp } from '../Entities/Otp.entity.js';

export interface IOtpRepository {
    save(otp: Otp): Promise<void>;
    consumeByTarget(target: string, code: string, clientIp: string): Promise<Otp | null>;
    deleteByTarget(target: string): Promise<void>;
}
