/**
 * Persistence boundary mapper for PCCUsers.
 *
 * Keeps Mongoose document metadata and mutable persistence containers out of
 * domain snapshots. It deliberately knows nothing about MongoDB models or
 * domain entity constructors, so adapters can compose it with their own ports.
 */
export type PCCUsersPersistenceRecord = Record<string, unknown>;

function cloneValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new Error('Invalid Date cannot cross the PCCUsers persistence boundary.');
    return new Date(value.getTime()) as T;
  }
  if (seen.has(value as object)) throw new Error('Cyclic values cannot cross the PCCUsers persistence boundary.');
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(cloneValue(item, seen));
    seen.delete(value);
    return copy as T;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('Only plain objects, arrays, primitives and Dates are supported by the PCCUsers mapper.');
  }
  const copy: Record<string, unknown> = {};
  seen.set(value as object, copy);
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    copy[key] = cloneValue(item, seen);
  }
  seen.delete(value as object);
  return copy as T;
}

function stripNestedPersistenceMetadata(value:unknown):unknown {
  if(value===null||typeof value!=='object'||value instanceof Date)return value;
  if(Array.isArray(value))return value.map(stripNestedPersistenceMetadata);
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==Object.prototype&&prototype!==null)return value;
  const clean:Record<string,unknown>={};
  for(const [key,item] of Object.entries(value as Record<string,unknown>)) {
    if(key!=='_id'&&key!=='__v')clean[key]=stripNestedPersistenceMetadata(item);
  }
  return clean;
}

export class PCCUsersMongoMapper {
  private static readonly persistenceMetadata = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

  static toPersistence<T>(snapshot: T): T {
    return cloneValue(snapshot);
  }

  static fromPersistence<T extends PCCUsersPersistenceRecord>(document: unknown): T {
    if (document === null || typeof document !== 'object' || Array.isArray(document)) {
      throw new Error('PCCUsers persistence document must be an object.');
    }
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(document as Record<string, unknown>)) {
      if (!this.persistenceMetadata.has(key)) clean[key] = stripNestedPersistenceMetadata(value);
    }
    return cloneValue(clean) as T;
  }

  static toEventRecord<T extends PCCUsersPersistenceRecord>(record: T): T {
    return this.toPersistence(record);
  }
}
