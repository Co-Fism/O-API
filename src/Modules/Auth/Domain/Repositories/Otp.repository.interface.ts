import { Otp } from '../Entities/Otp.entity.js';

export interface IOtpRepository {
    save(otp: Otp, requestId: string): Promise<void>;
    consumeByRequest(requestId: string, target: string, code: string): Promise<Otp | null>;
    deleteByRequest(requestId: string): Promise<void>;
}
