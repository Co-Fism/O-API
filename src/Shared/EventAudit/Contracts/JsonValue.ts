import { z } from 'zod';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** JSON transport values only: no Date, Buffer, bigint, undefined, NaN or functions. */
export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string().max(4096),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(JsonValueSchema).max(100),
  z.record(z.string().max(128), JsonValueSchema).refine(value => Object.keys(value).length <= 100),
]));

export function deepFreezeJson<T extends JsonValue>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreezeJson(child);
    Object.freeze(value);
  }
  return value;
}
