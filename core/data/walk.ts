/**
 * The walk over plain data, which makes a frozen copy as it checks it (core/data/plain.ts).
 *
 *   value -> scalar?  kept (finite numbers, strings, booleans, null)
 *         -> array?   each item walked; holes, extra properties, subclasses refused
 *         -> object?  each own key walked; symbols, getters, hidden keys, "__proto__" refused
 *         -> other    refused, by kind ("is a Date")
 *
 * A refusal is returned, never thrown, and collects its path on the way back up.
 */
import { article } from "../support/article.js";

/**
 * Why a value inside the data is refused. It collects its path on the way back up
 * (`.items`, `[2]`), so a path is only built when something is actually refused.
 */
export class DataRefusal {
  readonly problem: string;
  readonly #segments: string[] = [];

  constructor(problem: string) {
    this.problem = problem;
  }

  /** Adds the step from the parent into this value: `.key` or `[index]`. */
  within(segment: string): DataRefusal {
    this.#segments.unshift(segment);
    return this;
  }

  /** The full path of the refused value: `payload.items[2]`. */
  path(label: string): string {
    return label + this.#segments.join("");
  }
}

/** Deeper data is refused. Real contexts and payloads are a handful of levels deep. */
export const MAX_DEPTH = 64; // constant: part of the plain-data contract, the same on every host

/** How many object levels a sealed value has (1 for an object holding only scalars); for depth checks. */
const sealedHeights = new WeakMap<object, number>();

/** The height of a value this walk sealed, or undefined for a value it did not make. */
export function heightOfSealed(value: unknown): number | undefined {
  return typeof value === "object" && value !== null ? sealedHeights.get(value) : undefined;
}

/** Records the height of an object a commit has just sealed. */
export function rememberSealedHeight(value: object, height: number): void {
  sealedHeights.set(value, height);
}

/** Takes in one value: its copy, or the DataRefusal saying why not. */
export function walkValue(value: unknown, depth: number, seen: Set<object>): unknown {
  if (typeof value !== "object" || value === null) return walkScalar(value);
  if (depth >= MAX_DEPTH) return new DataRefusal(`is nested more than ${MAX_DEPTH} levels deep`);
  if (seen.has(value)) return new DataRefusal("refers back to itself (a circular reference)");
  if (Array.isArray(value)) return walkArray(value, depth, seen);
  if (!isPlainObject(value)) {
    const kind = kindOf(value);
    return new DataRefusal(`is ${article(kind)} ${kind}`);
  }
  return walkObject(value, depth, seen);
}

/** null, booleans, strings and finite numbers are kept; -0 becomes 0. Anything else is refused. */
function walkScalar(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value !== "number") return new DataRefusal(`is a ${typeof value}`);
  if (!Number.isFinite(value)) return new DataRefusal(`is ${String(value)}; only finite numbers are allowed`);
  return Object.is(value, -0) ? 0 : value;
}

function walkArray(items: unknown[], depth: number, seen: Set<object>): unknown {
  if (Object.getPrototypeOf(items) !== Array.prototype) return new DataRefusal("is a subclass of Array");
  // Read once: a Proxy could report one length to the check and another to the loop.
  const length = items.length;
  if (Reflect.ownKeys(items).length !== length + 1) return new DataRefusal("has holes or extra properties");
  seen.add(items);
  const copy: unknown[] = new Array<unknown>(length);
  let height = 1;
  for (let index = 0; index < length; index++) {
    const item = walkProperty(items, String(index), depth, seen);
    if (item instanceof DataRefusal) return item.within(`[${index}]`);
    copy[index] = item;
    height = Math.max(height, 1 + (heightOfSealed(item) ?? 0));
  }
  seen.delete(items);
  Object.freeze(copy);
  rememberSealedHeight(copy, height);
  return copy;
}

/** One own property, which must hold a plain value: not a getter or setter, not hidden. */
function walkProperty(source: object, key: string, depth: number, seen: Set<object>): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (!descriptor) return new DataRefusal(Array.isArray(source) ? "is a hole" : "is missing");
  if (!("value" in descriptor)) return new DataRefusal("is a getter or setter");
  if (!descriptor.enumerable && !Array.isArray(source)) return new DataRefusal("is hidden (not enumerable)");
  if (descriptor.value === undefined) return new DataRefusal("is undefined; use null, or leave it out");
  return walkValue(descriptor.value, depth + 1, seen);
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** "Date", "Map"... for messages. A hostile prototype or constructor cannot break the message. */
function kindOf(value: object): string {
  try {
    const name: unknown = Object.getPrototypeOf(value)?.constructor?.name;
    return typeof name === "string" && name !== "" ? name : "class instance";
  } catch {
    return "class instance";
  }
}

function walkObject(source: Record<string, unknown>, depth: number, seen: Set<object>): unknown {
  seen.add(source);
  const copy: Record<string, unknown> = {};
  let height = 1;
  // Every own key, at once: symbol and hidden keys are found here instead of slipping through.
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key === "symbol") return new DataRefusal("has symbol keys");
    // Assigning "__proto__" would replace the copy's prototype instead of adding a key.
    if (key === "__proto__") return new DataRefusal("is a reserved name").within(`.${key}`);
    const item = walkProperty(source, key, depth, seen);
    if (item instanceof DataRefusal) return item.within(`.${key}`);
    copy[key] = item;
    height = Math.max(height, 1 + (heightOfSealed(item) ?? 0));
  }
  seen.delete(source);
  Object.freeze(copy);
  rememberSealedHeight(copy, height);
  return copy;
}
