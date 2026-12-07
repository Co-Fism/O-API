import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { PCCUserTier } from '../../Domain/Enums/PCCUserTier.enum.js';
import { PCCUserRegistrySchema, PCCUserRegistryDocument } from '../../Infrastructure/Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventDocument } from '../../Infrastructure/Schemas/PCCUserEvent.schema.js';

@Injectable()
export class PCCUsersService {
    constructor(
        @InjectModel(PCCUserRegistrySchema.name)
        private readonly registryModel: Model<PCCUserRegistryDocument>,
        @InjectModel(PCCUserEventSchema.name)
        private readonly eventModel: Model<PCCUserEventDocument>,
    ) {}

    /**
     * Idempotently registers a User identity in the PCC control plane.
     * Event-first ordering makes an interrupted registration safely retryable:
     * the deterministic event ID prevents duplicate registration events.
     *
     * This does not yet migrate or copy legacy role/status data.
     */
    async registerUser(userId: string, actorId = 'system:user-provisioning'): Promise<PCCUserRegistryDocument> {
        const normalizedUserId = userId?.trim();
        if (!normalizedUserId) {
            throw new BadRequestException('A non-empty userId is required.');
        }

        const existing = await this.registryModel.findOne({ userId: normalizedUserId }).exec();
        if (existing) return existing;

        const eventId = `pcc-user:registered:${normalizedUserId}:v1`;
        const occurredAt = new Date();

        await this.eventModel.updateOne(
            { eventId },
            {
                $setOnInsert: {
                    eventId,
                    aggregateId: normalizedUserId,
                    eventType: 'PCC_USER_REGISTERED',
                    eventVersion: 1,
                    aggregateVersion: 1,
                    actorId,
                    occurredAt,
                    payload: {
                        controlTier: PCCUserTier.NORMAL,
                        schemaVersion: 1,
                        provisioningState: 'REGISTERED',
                    },
                },
            },
            { upsert: true },
        ).exec();

        await this.registryModel.updateOne(
            { userId: normalizedUserId },
            {
                $setOnInsert: {
                    userId: normalizedUserId,
                    controlTier: PCCUserTier.NORMAL,
                    schemaVersion: 1,
                    revision: 1,
                    provisioningState: 'REGISTERED',
                    lastEventId: eventId,
                },
            },
            { upsert: true },
        ).exec();

        const registry = await this.registryModel.findOne({ userId: normalizedUserId }).exec();
        if (!registry) {
            throw new Error('PCCUsers registration could not be materialized from its registration event.');
        }
        return registry;
    }

    async findByUserId(userId: string): Promise<PCCUserRegistryDocument | null> {
        return this.registryModel.findOne({ userId }).exec();
    }
}
