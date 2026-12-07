import { createHash } from 'node:crypto';
import { PCCUserCommandContext } from '../Ports/PCCUserCommandIdempotency.port.js';

function canonical(value: unknown): unknown {
  if (value instanceof Date) {
    const timestamp = value.getTime();
    if (!Number.isFinite(timestamp)) throw new Error('Invalid Date in PCCUsers command fingerprint input.');
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(source).sort().map(key => [key, canonical(source[key])]));
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error('Non-finite number in PCCUsers command fingerprint input.');
  }
  if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    throw new Error('Unsupported value in PCCUsers command fingerprint input.');
  }
  return value;
}

/** Creates a stable, command-scoped fingerprint; object key order never changes the hash. */
export function createPCCUserCommandContext(
  commandName: string,
  idempotencyKey: string,
  request: Record<string, unknown>,
): PCCUserCommandContext {
  const name = commandName.trim().toUpperCase();
  const key = idempotencyKey.trim();
  if (!name || name.length > 120) throw new Error('Invalid PCCUsers command name.');
  if (key.length < 8 || key.length > 200) throw new Error('PCCUsers idempotency key must contain between 8 and 200 characters.');
  const payload = JSON.stringify(canonical({ commandName: name, request }));
  return {
    commandName: name,
    idempotencyKey: key,
    requestFingerprint: createHash('sha256').update(payload).digest('hex'),
  };
}
