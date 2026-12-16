/**
 * Ready-made actions and guards for a number in the context.
 *
 *   const seconds = field<Oven>("seconds");
 *   from(cooking).on(tick).when(seconds.above(1)).do(seconds.subtract(1))
 *
 * Each one is named after what it does ("seconds - 1", "seconds > 1"), so diagrams
 * and logs read like the rule itself.
 */
import type { Immutable } from "../core/data/immutable.js";
import { inWords } from "../core/support/in-words.js";
import { type Action, action, type Guard, guard } from "./behaviour.js";

/** The keys of `C` whose values are numbers. */
export type NumberKey<C> = { [K in keyof C]-?: C[K] extends number ? K : never }[keyof C];

/** Ready-named actions and guards for one number in the context. */
export interface Field<C> {
  readonly key: NumberKey<C>;
  add(amount: number): Action<C>;
  subtract(amount: number): Action<C>;
  set(value: number): Action<C>;
  /** Moves to the next value in `values`, wrapping round: 100 -> 70 -> 40 -> 100. */
  cycle(values: readonly number[]): Action<C>;
  above(limit: number): Guard<C>;
  atMost(limit: number): Guard<C>;
  equals(expected: number): Guard<C>;
}

/** Ready-made actions and guards for the number at `key` in the context. */
export function field<C>(key: NumberKey<C>): Field<C> {
  const name = inWords(key);
  const read = (context: C | Immutable<C>): number => (context as C)[key] as number;
  const write = (context: C, value: number): void => {
    context[key] = value as C[NumberKey<C>];
  };
  return Object.freeze({
    key,
    add: (amount: number) => action<C>(`${name} + ${amount}`, ({ context }) => write(context, read(context) + amount)),
    subtract: (amount: number) =>
      action<C>(`${name} - ${amount}`, ({ context }) => write(context, read(context) - amount)),
    set: (value: number) => action<C>(`${name} = ${value}`, ({ context }) => write(context, value)),
    cycle: (values: readonly number[]) => cycleThrough(name, read, write, values),
    above: (limit: number) => guard<C>(`${name} > ${limit}`, ({ context }) => read(context) > limit),
    atMost: (limit: number) => guard<C>(`${name} <= ${limit}`, ({ context }) => read(context) <= limit),
    equals: (expected: number) => guard<C>(`${name} == ${expected}`, ({ context }) => read(context) === expected),
  });
}

/**
 * Steps a field through a list of values, back to the first after the last. A list that
 * is not a list of numbers makes an action with no function: reported when built.
 */
function cycleThrough<C>(
  name: string,
  read: (context: C) => number,
  write: (context: C, value: number) => void,
  given: readonly number[],
): Action<C> {
  const values = numbersIn(given);
  if (values === null) {
    return action<C>(`cycle ${name} (needs a list of numbers)`, undefined as never);
  }
  return action<C>(`cycle ${name} ${values.join("/")}`, ({ context }) => {
    const index = values.indexOf(read(context));
    const next = values[(index + 1) % values.length];
    if (next !== undefined) write(context, next);
  });
}

/** The list's numbers, read once and safely; null when it is not a non-empty list of numbers only. */
function numbersIn(given: unknown): readonly number[] | null {
  try {
    if (!Array.isArray(given)) return null;
    const values = given.filter((value): value is number => typeof value === "number");
    return values.length > 0 && values.length === given.length ? values : null;
  } catch {
    return null;
  }
}
