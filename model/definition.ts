/**
 * The base of every definition: a name for diagrams and logs, and the mistakes found
 * while defining it. Definitions never throw; `machine()` lists every noted mistake
 * at once when the machine is built.
 */
import { article } from "../core/support/article.js";
import { inWords } from "../core/support/in-words.js";
import { isInstance, isObject } from "../core/support/shape.js";

/** Every definition has a name for diagrams and logs, and may carry a noted mistake. */
export abstract class Definition {
  readonly #problems: string[] = [];

  /** The name, as given; a name that is not a string is shown in words (and reported). */
  readonly name: string;

  protected constructor(name: unknown, kind: string) {
    this.name = typeof name === "string" ? name : inWords(name);
    for (const problem of nameProblems(name, kind)) this.note(problem);
  }

  /** Mistakes found while defining this object; empty when it is fine. A frozen copy: read at build time only. */
  get problems(): readonly string[] {
    return Object.freeze([...this.#problems]);
  }

  /**
   * Whether `value` is a definition this library made: a check on the private field
   * itself, which a Proxy around a definition (or a look-alike) can never pass.
   */
  static isDefinition(value: unknown): value is Definition {
    return isObject(value) && #problems in value;
  }

  protected note(problem: string): void {
    this.#problems.push(problem);
  }

  /** Takes on the mistakes of a part (a state's actions, a rule's guard), so they are reported too. */
  protected adopt(...parts: readonly unknown[]): void {
    for (const part of parts) {
      if (Definition.isDefinition(part)) for (const problem of part.problems) this.note(problem);
      else if (part !== null) this.note(`${this.name}: ${inWords(part)} is not a definition made by this library.`);
    }
  }
}

/**
 * Whether `value` is a definition of this kind made by this library: the brand check
 * (`Definition.isDefinition`) and the kind together. A Proxy, even one that forwards
 * every read to a real definition, is never one: the builders report it, never use it.
 */
export function isOwn<T>(value: unknown, kind: { readonly prototype: T }): value is T {
  return Definition.isDefinition(value) && isInstance(value, kind);
}

/** ["A state needs a name."] when `name` is empty or not a string; no problems when it is fine. */
export function nameProblems(name: unknown, kind: string): string[] {
  const opening = article(kind) === "an" ? "An" : "A";
  if (typeof name !== "string" || name.trim() === "") return [`${opening} ${kind} needs a name.`];
  // A line break in a name would break the diagrams and tables drawn from it.
  if (/[\r\n]/.test(name)) return [`${opening} ${kind} name has a line break: ${JSON.stringify(name)}.`];
  return [];
}
