/**
 * Plain data: what a machine's context, an event's payload and a snapshot may hold.
 *
 * The machine keeps its own data and hands out frozen data, so no caller can change
 * a machine's data behind its back. To make that safe and predictable, only plain
 * data is allowed:
 *
 *   allowed:   null, true/false, finite numbers, strings, arrays, plain objects
 *   refused:   undefined inside objects, NaN/Infinity, Dates, Maps, class instances,
 *              array subclasses, extra properties on arrays, functions, symbols,
 *              getters, holes in arrays, circular references, a "__proto__" key,
 *              and nesting deeper than MAX_DEPTH
 *
 * Two ways to handle data:
 *
 *   sealData     for data coming in (a payload, the starting context, a draft an
 *                action filled in): checks it and keeps a frozen copy, so nothing
 *                outside keeps a handle on the machine's data, and nothing from
 *                outside (a Proxy, an object still shared) ever gets in
 *   cloneSealed  for data the machine has already sealed (to make an action's draft):
 *                a plain copy with no checks, because sealed data passed them all
 *
 * A refusal names the exact place, e.g. "payload.items[2] is a Date". None of them ever
 * throws: a hostile object (a Proxy whose traps throw, a getter on the prototype)
 * is refused like any other value that is not plain data. What passes is copied, so
 * the data never holds an object it does not own.
 */
import { err, type ErrorInfo, ok, type Result } from "../result.js";
import { inWords } from "../support/in-words.js";
import { isObject } from "../support/shape.js";
import type { Immutable } from "./immutable.js";
import { DataRefusal, walkValue } from "./walk.js";

/** Why a value is not plain data. */
export interface DataError extends ErrorInfo {
  readonly code: "INVALID_DATA";
  /** Where the problem is, written like JavaScript: `context.items[2]`. */
  readonly path: string;
}

/**
 * Checks plain data and keeps a frozen copy of it: the data never holds an object from
 * outside (not a Proxy, not one outside code can still change), and outside objects are
 * never frozen. `undefined` at the top level is allowed (an event with no payload).
 */
export function sealData<T>(value: T, label: string): Result<Immutable<T>, DataError> {
  return takeIn(value, label, new Set()) as Result<Immutable<T>, DataError>;
}

/** An unfrozen copy of sealed data, for an action to change. Sealed data needs no checks. */
export function cloneSealed<T>(data: Immutable<T>): T {
  if (!isObject(data)) return data as T;
  if (Array.isArray(data)) return data.map((item: unknown) => cloneSealed(item)) as T;
  const copied: Record<string, unknown> = {};
  for (const key of Object.keys(data)) copied[key] = cloneSealed((data as Record<string, unknown>)[key]);
  return copied as T;
}

function takeIn(value: unknown, label: string, seen: Set<object>): Result<unknown, DataError> {
  if (value === undefined) return ok(value);
  try {
    const taken = walkValue(value, 0, seen);
    return taken instanceof DataRefusal ? refuse(taken.path(label), taken.problem) : ok(taken);
  } catch (thrown) {
    return refuse(label, `could not be read (${inWords(thrown)})`);
  }
}

function refuse(path: string, problem: string): Result<never, DataError> {
  return err({ code: "INVALID_DATA", message: `${path} ${problem}.`, path });
}
