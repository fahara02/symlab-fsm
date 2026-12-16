/** Conditions and guards share a boolean Result protocol, not an action role. */
import { NamedDefinition, dependenciesOf } from "./identity.js";
import {
  fault,
  success,
  normalizeResult,
  type ErrorInfo,
  type FsmError,
  type Result,
} from "../result.js";
import type { EmptyContext } from "./data.js";
import type { PredicateHandler, PredicateScope } from "./scopes.js";
abstract class Predicate<
  C extends object,
  E extends ErrorInfo,
> extends NamedDefinition {
  readonly dependencies: readonly NamedDefinition[];
  readonly valid: Result<void>;
  constructor(
    name: string,
    private readonly handler: boolean | PredicateHandler<C, E> = true,
    kind: "condition" | "guard" = "condition",
  ) {
    super(kind, name);
    this.dependencies = dependenciesOf(
      typeof handler === "function" ? handler : undefined,
    );
    this.valid =
      typeof handler === "boolean" || typeof handler === "function"
        ? success(undefined)
        : fault("INVALID_CONFIGURATION");
    Object.freeze(this);
  }
  async evaluate(
    scope: PredicateScope<C>,
    override?: PredicateHandler<C, E>,
  ): Promise<Result<boolean, E | FsmError>> {
    try {
      const handler = override ?? this.handler;
      if (typeof handler === "boolean") return success(handler);
      const result = normalizeResult(await handler(scope));
      if (!result.ok) return result;
      return typeof result.value === "boolean"
        ? result
        : fault("INVALID_CALLBACK_RESULT");
    } catch {
      return fault("CALLBACK_THROWN");
    }
  }
}
export class Condition<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
> extends Predicate<C, E> {
  declare private readonly conditionBrand: C;
  constructor(name: string, handler: boolean | PredicateHandler<C, E> = true) {
    super(name, handler, "condition");
  }
}
export class Guard<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
> extends Predicate<C, E> {
  declare private readonly guardBrand: C;
  constructor(name: string, handler: boolean | PredicateHandler<C, E> = true) {
    super(name, handler, "guard");
  }
}
export function condition<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
>(
  name: string,
  handler: boolean | PredicateHandler<C, E> = true,
): Condition<C, E> {
  return new Condition(name, handler);
}
export function guard<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
>(name: string, handler: boolean | PredicateHandler<C, E> = true): Guard<C, E> {
  return new Guard(name, handler);
}
