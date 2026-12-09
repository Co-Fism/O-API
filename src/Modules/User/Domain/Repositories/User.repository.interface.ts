import { UserTemp } from '../Entities/User.entity.js';
import { UserId } from '../ValueObjects/UserId.vo.js';
import { Email } from '../ValueObjects/Email.vo.js';
import { Username } from '../ValueObjects/Username.vo.js';
import { Phonenumber } from '../ValueObjects/Phonenumber.vo.js';

interface IUserRepository {
    findById(id: UserId): Promise<UserTemp | null>;

    findByEmail(email: Email): Promise<UserTemp | null>;

    findByUsername(username: Username): Promise<UserTemp | null>;

    findByPhone(phone: Phonenumber): Promise<UserTemp | null>;

    findAll(options?: {
        skip?: number;
        limit?: number;
        role?: string;
        status?: string;
    }): Promise<UserTemp[]>;

    save(user: UserTemp): Promise<void>;

    claimNextPccProvisioning(leaseId: string, leaseUntil: Date): Promise<{
        userId: string;
        status: import('../Enums/Status.enum.js').UserStatus;
        attempts: number;
    } | null>;

    markPccProvisioningReady(userId: string, leaseId?: string): Promise<boolean>;

    markPccProvisioningRetry(userId: string, leaseId: string, nextAttemptAt: Date, errorCode: string): Promise<boolean>;

    projectLegacyStatus(userId: string, expectedStatus: import('../Enums/Status.enum.js').UserStatus, nextStatus: import('../Enums/Status.enum.js').UserStatus): Promise<boolean>;

    saveStatusChange(user: UserTemp, expectedStatus: string): Promise<boolean>;

    delete(id: UserId): Promise<void>;

    softDelete(id: UserId): Promise<void>;

    existsByEmail(email: Email): Promise<boolean>;

    existsByUsername(username: Username): Promise<boolean>;

    existsByPhone(phone: Phonenumber): Promise<boolean>;

    count(options?: { role?: string; status?: string }): Promise<number>;
}
export{IUserRepository}