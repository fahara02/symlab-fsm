/** Built-in numeric operations remove repetitive application callbacks. */
import { NamedDefinition, dependsOn } from "./identity.js";
import { fault, success } from "../result.js";
import type { PredicateHandler, TransitionHandler } from "./scopes.js";
export type NumericKey<C> = {
  [K in keyof C]-?: C[K] extends number ? K : never;
}[keyof C];
export class ControlValue<C extends object> extends NamedDefinition {
  constructor(
    name: string,
    private readonly key: NumericKey<C>,
  ) {
    super("controlValue", name);
    Object.freeze(this);
  }
  private read(context: Readonly<C>): number | null {
    const value = context[this.key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  greaterThan(limit: number): PredicateHandler<C> {
    const handler: PredicateHandler<C> = ({ context }) => {
      const value = this.read(context);
      return value === null || !Number.isFinite(limit)
        ? fault("INVALID_CONTEXT")
        : success(value > limit);
    };
    return dependsOn(handler, this);
  }
  equals(expected: number): PredicateHandler<C> {
    const handler: PredicateHandler<C> = ({ context }) => {
      const value = this.read(context);
      return value === null || !Number.isFinite(expected)
        ? fault("INVALID_CONTEXT")
        : success(value === expected);
    };
    return dependsOn(handler, this);
  }
  atMost(limit: number): PredicateHandler<C> {
    const handler: PredicateHandler<C> = ({ context }) => {
      const value = this.read(context);
      return value === null || !Number.isFinite(limit)
        ? fault("INVALID_CONTEXT")
        : success(value <= limit);
    };
    return dependsOn(handler, this);
  }
  cycle(values: readonly number[]): TransitionHandler<C> {
    const sequence = Object.freeze([...values]);
    const handler: TransitionHandler<C> = ({ context }) => {
      const before = this.read(context);
      if (
        before === null ||
        !sequence.length ||
        sequence.some((value) => !Number.isFinite(value))
      )
        return fault("INVALID_CONTEXT");
      const index = sequence.indexOf(before);
      if (index < 0) return fault("INVALID_CONTEXT");
      const after = sequence[(index + 1) % sequence.length]!;
      context[this.key] = after as C[NumericKey<C>];
      return success(after);
    };
    return dependsOn(handler, this);
  }
  private operation(amount: number, replace: boolean): TransitionHandler<C> {
    const handler: TransitionHandler<C> = ({ context }) => {
      const before = this.read(context),
        after = replace ? amount : (before ?? 0) + amount;
      if (before === null || !Number.isFinite(after))
        return fault("INVALID_CONTEXT");
      context[this.key] = after as C[NumericKey<C>];
      return success(after);
    };
    return dependsOn(handler, this);
  }
  add(amount: number): TransitionHandler<C> {
    return this.operation(amount, false);
  }
  subtract(amount: number): TransitionHandler<C> {
    return this.operation(-amount, false);
  }
  set(value: number): TransitionHandler<C> {
    return this.operation(value, true);
  }
}
export function controlValue<C extends object>(
  name: string,
  key: NumericKey<C>,
): ControlValue<C> {
  return new ControlValue(name, key);
}
