/**
 * A part's name for an error report, read in a way that never throws: a report must not
 * fail because the part it describes is broken.
 */

/** A part's name, or `fallback` when it has none or reading it throws: for error reports, which must not throw. */
export function nameOrFallback(part: unknown, fallback: string): string {
  try {
    const name: unknown = (part as { readonly name?: unknown } | null | undefined)?.name;
    return typeof name === "string" ? name : fallback;
  } catch {
    return fallback;
  }
}
