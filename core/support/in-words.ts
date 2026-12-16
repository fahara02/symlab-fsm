/**
 * Error messages about outside code, which can throw anything.
 */

/**
 * Says what a value is, in words, without ever throwing itself. Outside code can
 * throw anything: an Error, a string, an object with no prototype, an Error whose
 * `message` is a getter that throws. All of them become a readable sentence.
 */
export function inWords(value: unknown): string {
  try {
    if (value instanceof Error && typeof value.message === "string") return value.message;
    if (typeof value === "string") return value;
    return String(value);
  } catch {
    return "a value that cannot be shown";
  }
}
