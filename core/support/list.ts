/**
 * Options that may be given as one value or as many.
 */

/** One value or a list of them, as a list: `entry: beep` and `entry: [beep, light]` both work. */
export function listOf<T>(given: T | readonly T[] | undefined): readonly T[] {
  if (given === undefined) return [];
  return Array.isArray(given) ? (given as readonly T[]) : [given as T];
}
