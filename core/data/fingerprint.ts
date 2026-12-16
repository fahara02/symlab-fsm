/**
 * Fingerprints: how a repeated keyed request is recognised.
 *
 *   fingerprint(data)  the same text for the same data, whatever its key order
 *   digest(text)       a short, stable summary of a long text (64-bit FNV-1a, as hex)
 */
import { isObject } from "../support/shape.js";

/** The same text for the same data, whatever order its keys were written in. `data` must be plain data. */
export function fingerprint(data: unknown): string {
  return JSON.stringify(data, (_key, value: unknown) =>
    isObject(value) && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/**
 * A short, stable summary of a long text: two runs, or two processes, give the same
 * digest for the same text. Not a security hash; it tells models apart, nothing more.
 */
export function digest(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index++) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}
