/**
 * The rules a builder checks, plans and describes: the list it was given, read once into
 * a frozen copy. A list whose items change between reads (an index getter, a Proxy)
 * cannot pass the checks with one rule and hand the machine another. The same, unchanged
 * list gives the same copy, so machines built from one model share one plan.
 */
import type { ErrorInfo } from "../../core/result.js";
import type { AnyTransition } from "../../model/transitions/transition.js";

/** Each list of transitions given, read once into a frozen copy: shared while the list is unchanged. */
const copies = new WeakMap<object, readonly AnyTransition<unknown, ErrorInfo>[]>();

/** The transitions given, as one frozen copy: the same copy while the list is unchanged. */
export function rulesOf<C, E extends ErrorInfo>(given: readonly AnyTransition<C, E>[]): readonly AnyTransition<C, E>[] {
  const fresh = Object.freeze(Array.from(given));
  const earlier = copies.get(given) as readonly AnyTransition<C, E>[] | undefined;
  if (earlier && sameTransitions(earlier, fresh)) return earlier;
  copies.set(given, fresh as readonly AnyTransition<unknown, ErrorInfo>[]);
  return fresh;
}

function sameTransitions<C, E extends ErrorInfo>(
  planned: readonly AnyTransition<C, E>[],
  given: readonly AnyTransition<C, E>[],
): boolean {
  return planned.length === given.length && planned.every((transition, position) => transition === given[position]);
}
