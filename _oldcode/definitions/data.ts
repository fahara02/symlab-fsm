/** Plain immutable data. Accessors, cycles, sparse arrays and nested undefined are rejected. */
import { fault, success, type Result } from "../result.js";
export type Value = void | null | boolean | number | string | object;
export type Immutable<T> = T extends object
  ? { readonly [K in keyof T]: Immutable<T[K]> }
  : T;
export type MaybePromise<T> = T | PromiseLike<T>;
export type EmptyContext = Record<string, never>;
type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };
function clone(
  value: unknown,
  ancestors: Set<object>,
  frozen: boolean,
): Result<Json> {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return success(value);
  if (typeof value === "number")
    return Number.isFinite(value)
      ? success(Object.is(value, -0) ? 0 : value)
      : fault("INVALID_EVENT");
  if (typeof value !== "object" || ancestors.has(value))
    return fault("INVALID_EVENT");
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return fault("INVALID_EVENT");
  if (Reflect.ownKeys(value).some((key) => typeof key === "symbol"))
    return fault("INVALID_EVENT");
  ancestors.add(value);
  if (Array.isArray(value)) {
    const result: Json[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor))
        return fault("INVALID_EVENT");
      const item = clone(descriptor.value, ancestors, frozen);
      if (!item.ok) return item;
      result.push(item.value);
    }
    ancestors.delete(value);
    return success(frozen ? Object.freeze(result) : result);
  }
  const result: Record<string, Json> = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return fault("INVALID_EVENT");
    const item = clone(descriptor.value, ancestors, frozen);
    if (!item.ok) return item;
    result[key] = item.value;
  }
  ancestors.delete(value);
  return success(frozen ? Object.freeze(result) : result);
}
export function copyData<T extends Value>(
  value: T,
  frozen = true,
): Result<Immutable<T>> {
  try {
    if (value === undefined) return success(undefined as Immutable<T>);
    const result = clone(value, new Set(), frozen);
    return result.ok ? success(result.value as Immutable<T>) : result;
  } catch {
    return fault("INVALID_EVENT");
  }
}
