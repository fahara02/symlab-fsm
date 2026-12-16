/**
 * Reading values from outside code safely: is it an object, does it have a method?
 */

/** True for any non-null object, so its properties can be read. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * `value instanceof kind`, which never throws: a Proxy whose `getPrototypeOf` trap
 * throws is simply not an instance.
 */
export function isInstance<T>(value: unknown, kind: { readonly prototype: T }): value is T {
  try {
    return value instanceof (kind as unknown as abstract new () => unknown);
  } catch {
    return false;
  }
}

/** True when `value` is an object with a function called `method`. */
export function hasMethod(value: unknown, method: string): boolean {
  return isObject(value) && typeof value[method] === "function";
}
