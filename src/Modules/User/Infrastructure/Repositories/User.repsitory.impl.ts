import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { IUserRepository } from '../../Domain/Repositories/User.repository.interface.js';
import { UserTemp } from '../../Domain/Entities/User.entity.js';
import { UserId } from '../../Domain/ValueObjects/UserId.vo.js';
import { Email } from '../../Domain/ValueObjects/Email.vo.js';
import { Username } from '../../Domain/ValueObjects/Username.vo.js';
import { Phonenumber } from '../../Domain/ValueObjects/Phonenumber.vo.js';

import { UserSchema, UserDocument } from '../Schemas/User.schema.js';
import { UserInfrastructureMapper } from '../Mappers/User.mapper.js';
import { UserStatus } from '../../Domain/Enums/Status.enum.js';

@Injectable()
class UserRepositoryImpl implements IUserRepository {
    constructor(
        @InjectModel(UserSchema.name)
        private readonly userModel: Model<UserDocument>,
    ) { }
    async existsByEmail(email: Email): Promise<boolean> {
        const count = await this.userModel.countDocuments({ email: email.getValue() });
        return count > 0;
    }
    async existsByUsername(username: Username): Promise<boolean> {
        const count = await this.userModel.countDocuments({ username: username.getValue() });
        return count > 0;
    }
    async existsByPhone(phone: Phonenumber): Promise<boolean> {
        const count = await this.userModel.countDocuments({ phoneNumber: phone.getValue() });
        return count > 0;
    }
    async save(user: UserTemp): Promise<void> {
        const data = UserInfrastructureMapper.toPersistence(user);
        await this.userModel.updateOne(
            { _id: user.getId().getValue() },
            { $set: data, $setOnInsert: { pccProvisioningState: 'PENDING', pccProvisioningInitialUserStatus: data.status, pccProvisioningAttempts: 0, pccProvisioningNextAttemptAt: new Date(0) } },
            { upsert: true }
        );
    }

    async claimNextPccProvisioning(leaseId: string, leaseUntil: Date): Promise<{
        userId: string;
        status: UserStatus;
        attempts: number;
    } | null> {
        const now = new Date();
        const doc = await this.userModel.findOneAndUpdate(
            {
                $or: [
                    { pccProvisioningState: 'PENDING', pccProvisioningNextAttemptAt: { $lte: now } },
                    { pccProvisioningState: 'PROCESSING', pccProvisioningLeaseUntil: { $lte: now } },
                ],
            },
            {
                $set: {
                    pccProvisioningState: 'PROCESSING',
                    pccProvisioningLeaseId: leaseId,
                    pccProvisioningLeaseUntil: leaseUntil,
                },
                $inc: { pccProvisioningAttempts: 1 },
            },
            { sort: { pccProvisioningNextAttemptAt: 1, createdAt: 1 }, new: true },
        ).select({ _id: 1, pccProvisioningInitialUserStatus: 1, status: 1, pccProvisioningAttempts: 1 }).lean().exec();
        if (!doc) return null;
        return {
            userId: String(doc._id),
            status: (doc.pccProvisioningInitialUserStatus ?? doc.status) as UserStatus,
            attempts: Number(doc.pccProvisioningAttempts ?? 1),
        };
    }

    async markPccProvisioningReady(userId: string, leaseId?: string): Promise<boolean> {
        const update = {
            $set: { pccProvisioningState: 'READY', pccProvisioningLastErrorCode: null },
            $unset: { pccProvisioningLeaseId: 1, pccProvisioningLeaseUntil: 1 },
        };
        const result = leaseId
            ? await this.userModel.updateOne(
                { _id: userId, pccProvisioningState: 'PROCESSING', pccProvisioningLeaseId: leaseId },
                update,
            ).exec()
            : await this.userModel.updateOne(
                { _id: userId, pccProvisioningState: { $ne: 'READY' } },
                update,
            ).exec();
        if (result.modifiedCount === 1) return true;
        if (leaseId) return false;
        return Boolean(await this.userModel.exists({ _id: userId, pccProvisioningState: 'READY' }));
    }

    async markPccProvisioningRetry(
        userId: string,
        leaseId: string,
        nextAttemptAt: Date,
        errorCode: string,
    ): Promise<boolean> {
        const result = await this.userModel.updateOne(
            { _id: userId, pccProvisioningState: 'PROCESSING', pccProvisioningLeaseId: leaseId },
            {
                $set: {
                    pccProvisioningState: 'PENDING',
                    pccProvisioningNextAttemptAt: nextAttemptAt,
                    pccProvisioningLastErrorCode: errorCode.slice(0, 100),
                },
                $unset: { pccProvisioningLeaseId: 1, pccProvisioningLeaseUntil: 1 },
            },
        ).exec();
        return result.modifiedCount === 1;
    }
    async projectLegacyStatus(userId: string, expectedStatus: UserStatus, nextStatus: UserStatus): Promise<boolean> {
        const result = await this.userModel.updateOne(
            { _id: userId, status: expectedStatus },
            { $set: { status: nextStatus, updatedAt: new Date() } },
        ).exec();
        return result.modifiedCount === 1;
    }

    async saveStatusChange(user: UserTemp, expectedStatus: UserStatus): Promise<boolean> {
        const result = await this.userModel.updateOne(
            { _id: user.getId().getValue(), status: expectedStatus },
            {
                $set: {
                    status: user.getStatus().getValue(),
                    updatedAt: user.getUpdatedAt(),
                },
            },
        );
        return result.modifiedCount === 1;
    }

    async findById(id: UserId): Promise<UserTemp | null> {
        const doc = await this.userModel.findById(id.getValue());
        if (!doc) return null;
        return UserInfrastructureMapper.toDomain(doc);
    }
    async findByEmail(email: Email): Promise<UserTemp | null> {
        const doc = await this.userModel.findOne({ email: email.getValue() });
        if (!doc) return null;
        return UserInfrastructureMapper.toDomain(doc);
    }
    async findByUsername(username: Username): Promise<UserTemp | null> {
        const doc = await this.userModel.findOne({ username: username.getValue() });
        if (!doc) return null;
        return UserInfrastructureMapper.toDomain(doc);
    }
    async findByPhone(phone: Phonenumber): Promise<UserTemp | null> {
        const doc = await this.userModel.findOne({ phoneNumber: phone.getValue() });
        if (!doc) return null;
        return UserInfrastructureMapper.toDomain(doc);
    }
    async findAll(options?: { skip?: number; limit?: number; role?: string; status?: string }): Promise<UserTemp[]> {
        const query: any = {};
        if (options?.role) query.role = options.role;
        if (options?.status) query.status = options.status;

        const docs = await this.userModel
            .find(query)
            .skip(options?.skip || 0)
            .limit(options?.limit || 20)
            .exec();

        return docs.map(doc => UserInfrastructureMapper.toDomain(doc));
    }
    async softDelete(id: UserId): Promise<void> {
        await this.userModel.updateOne(
            { _id: id.getValue() },
            { $set: { status: 'DELETED', updatedAt: new Date() } }
        );
    }
    async count(options?: { role?: string; status?: string }): Promise<number> {
        const query: any = {};
        if (options?.role) query.role = options.role;
        if (options?.status) query.status = options.status;

        return await this.userModel.countDocuments(query);
    }
    async delete(id: UserId): Promise<void> {
        await this.userModel.deleteOne({ _id: id.getValue() });
    }

}
export{UserRepositoryImpl}