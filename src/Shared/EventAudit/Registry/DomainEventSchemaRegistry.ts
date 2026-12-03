import type { ZodType } from 'zod';
import { parseDomainEventEnvelope, type DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import { deepFreezeJson, JsonValueSchema, type JsonValue } from '../Contracts/JsonValue.js';

export class UnsupportedDomainEventVersionError extends Error {
  constructor(
    readonly eventName: string,
    readonly schemaVersion: number,
  ) {
    super(`Unsupported domain event version: ${eventName}@v${schemaVersion}`);
    this.name = 'UnsupportedDomainEventVersionError';
  }
}

export class DomainEventSchemaRegistry {
  private readonly schemas = new Map<string, ZodType>();

  register<TPayload extends Record<string, unknown>>(
    eventName: string,
    schemaVersion: number,
    payloadSchema: ZodType<TPayload>,
  ): void {
    if (!eventName.trim() || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
      throw new TypeError('A valid eventName and positive schemaVersion are required.');
    }
    const key = this.key(eventName, schemaVersion);
    if (this.schemas.has(key)) {
      throw new Error(`DOMAIN_EVENT_SCHEMA_ALREADY_REGISTERED:${key}`);
    }
    this.schemas.set(key, payloadSchema);
  }

  parse(value: unknown): DomainEventEnvelope {
    const envelope = parseDomainEventEnvelope(value);
    const schema = this.schemas.get(this.key(envelope.eventName, envelope.schemaVersion));
    if (!schema) {
      throw new UnsupportedDomainEventVersionError(envelope.eventName, envelope.schemaVersion);
    }

    const schemaPayload = schema.parse(envelope.payload);
    const payload = JsonValueSchema.parse(schemaPayload);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new TypeError('A domain event payload must be a JSON object.');
    }
    deepFreezeJson(payload as JsonValue);
    return Object.freeze({ ...envelope, payload }) as DomainEventEnvelope;
  }

  has(eventName: string, schemaVersion: number): boolean {
    return this.schemas.has(this.key(eventName, schemaVersion));
  }

  private key(eventName: string, schemaVersion: number): string {
    return `${eventName}@v${schemaVersion}`;
  }
}
