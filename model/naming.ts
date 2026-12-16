/**
 * Names for the plain functions an application passes as actions and guards, so
 * diagrams, logs and errors read like words.
 */

/** A plain function's name, made readable for diagrams: `heaterOn` becomes "heater on". */
export function handlerName(handler: unknown, kind: string): string {
  try {
    const raw: unknown = typeof handler === "function" ? handler.name : "";
    const name = typeof raw === "string" ? raw.replace(/^bound /, "") : "";
    return name === "" ? `unnamed ${kind}` : readable(name);
  } catch {
    return `unnamed ${kind}`;
  }
}

/** `heaterOn` becomes "heater on": code names read as words in diagrams. */
export function readable(identifier: string): string {
  return identifier.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}
