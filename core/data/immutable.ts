/**
 * Read-only data, in the type system.
 *
 * `Immutable<T>` is what a snapshot, a payload and a guard's view of the data are.
 * At run time the same data is frozen (core/data/plain.ts).
 */

/** A value that is deeply read-only. Snapshots and payloads are handed out like this. */
export type Immutable<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object
    ? { readonly [K in keyof T]: Immutable<T[K]> }
    : T;
