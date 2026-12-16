/**
 * States and their behaviour: they refer to each other, so they live together.
 *
 *   a State runs Actions on entry and on exit
 *   an Action (or a Guard) is shown a scope that names the States the step goes between
 *
 *   state("Cooking", { entry: heaterOn, exit: heaterOff })   a state and its behaviour
 *   finalState("Done")                                       ends the machine: nothing leaves it
 *   action("Beep", beep), actions(hardware)                  what the application does
 *   guard("Time remains", test), not(guard)                  what it decides; a guard may only look
 *
 * Wherever an Action or a Guard is expected, a plain function works too; it is named
 * after itself (`heaterOn` reads "heater on" in diagrams: model/naming.ts).
 */
import type { Immutable } from "../core/data/immutable.js";
import { type ErrorInfo, ok, readResult, type Result } from "../core/result.js";
import { EMPTY } from "../core/support/empty.js";
import { isThenable } from "../core/support/eventually.js";
import { inWords } from "../core/support/in-words.js";
import { listOf } from "../core/support/list.js";
import { whenSettled } from "../core/support/settled.js";
import { isObject } from "../core/support/shape.js";
import type { Event, SignalEvent } from "./events/event.js";
import { Definition, isOwn } from "./definition.js";
import { handlerName, readable } from "./naming.js";
import type { AbortSignal } from "./signal.js";

// ---------------------------------------------------------------------------------
// What handlers are shown, and what they may answer
// ---------------------------------------------------------------------------------

/** What a guard is shown: everything about the step, nothing it can change. */
export interface GuardScope<C, P = unknown> {
  readonly context: Immutable<C>;
  readonly payload: Immutable<P>;
  readonly event: Event<P>;
  readonly from: State<C>;
  readonly to: State<C>;
  readonly machine: string;
}

/** What an action is given: the same, plus the context to change and a way to raise events. */
export interface ActionScope<C, P = unknown> extends Omit<GuardScope<C, P>, "context"> {
  /** A draft of the data, to change. */
  readonly context: C;
  /** Queues another event, to run after this step. */
  readonly raise: Raise;
  /** Aborted when this action times out (HANDLER_TIMEOUT); made on first use. */
  readonly signal: AbortSignal;
}

/** Queues another event to be handled after the current step finishes. */
export type Raise = <P>(event: SignalEvent<P>, ...payload: PayloadArgument<P>) => Result<void>;

/** `send(event)` for events without data, `send(event, data)` for events that carry it. */
export type PayloadArgument<P> = [P] extends [void] ? [] : [payload: P];

/** A handler may answer directly, with a Result, or later (a Promise of either). */
export type Answer<T, E extends ErrorInfo> = T | Result<T, E> | Promise<T | Result<T, E>>;

/** An action written as a plain function: it may change `scope.context`. */
export type ActionHandler<C, P = unknown, E extends ErrorInfo = ErrorInfo> = (
  scope: ActionScope<C, P>,
) => Answer<unknown, E>;

/** A guard written as a plain function: it must answer true or false. */
export type GuardHandler<C, P = unknown, E extends ErrorInfo = ErrorInfo> = (
  scope: GuardScope<C, P>,
) => Answer<boolean, E>;

/** Wherever an action is expected, a plain function works too; its function name becomes its name. */
export type ActionLike<C, P = unknown, E extends ErrorInfo = ErrorInfo> = Action<C, P, E> | ActionHandler<C, P, E>;

/** Wherever a guard is expected, a plain function works too. */
export type GuardLike<C, P = unknown, E extends ErrorInfo = ErrorInfo> = Guard<C, P, E> | GuardHandler<C, P, E>;

// ---------------------------------------------------------------------------------
// Actions: what the application does
// ---------------------------------------------------------------------------------

/** A named piece of behaviour: an entry/exit action of a state or an effect of a transition. */
export class Action<C, P = unknown, E extends ErrorInfo = ErrorInfo> extends Definition {
  readonly run: ActionHandler<C, P, E>;

  constructor(name: string, run: ActionHandler<C, P, E>) {
    super(name, "action");
    this.run = run;
    if (typeof run !== "function") this.note(`Action "${this.name}" needs a function.`);
    Object.freeze(this);
  }
}

/** Names a piece of behaviour, so diagrams and errors can mention it. */
export function action<C, P = unknown, E extends ErrorInfo = ErrorInfo>(
  name: string,
  run: ActionHandler<C, P, E>,
): Action<C, P, E> {
  return new Action(name, run);
}

/**
 * Names a whole set of handlers after their keys, ready to use in states and rules:
 *
 *   const out = actions(hardware);   // hardware.heaterOn -> action "heater on"
 *   state("Cooking", { entry: out.heaterOn })
 */
export function actions<C, K extends string, E extends ErrorInfo = ErrorInfo>(
  handlers: Readonly<Record<K, ActionHandler<C, unknown, E>>>,
): Readonly<Record<K, Action<C, unknown, E>>> {
  if (!isObject(handlers)) return unreadableActions();
  let keys: K[];
  try {
    keys = handlerKeys(handlers) as K[];
  } catch {
    return unreadableActions();
  }
  const named = {} as Record<K, Action<C, unknown, E>>;
  for (const key of keys) {
    // A handler that cannot be read becomes an action with no function: reported at build.
    const handler = readHandler(handlers, key);
    const run = typeof handler === "function" ? onItsObject(handlers, handler) : handler;
    named[key] = new Action(readable(key), run as ActionHandler<C, unknown, E>);
  }
  return Object.freeze(named);
}

/** Accepts an Action or a plain function; a plain function is named after itself. */
export function toAction<C, P, E extends ErrorInfo>(given: ActionLike<C, P, E>): Action<C, P, E> {
  return isOwn<Action<C, P, E>>(given, Action) ? given : new Action(handlerName(given, "action"), given);
}

// ---------------------------------------------------------------------------------
// Guards: what it decides
// ---------------------------------------------------------------------------------

/** A named yes/no question asked before a transition is allowed. */
export class Guard<C, P = unknown, E extends ErrorInfo = ErrorInfo> extends Definition {
  readonly test: GuardHandler<C, P, E>;

  /** `madeFrom`: guards this one is made from (`not(guard)`); their mistakes are this one's too. */
  constructor(name: string, test: GuardHandler<C, P, E>, madeFrom: readonly Definition[] = []) {
    super(name, "guard");
    this.test = test;
    if (typeof test !== "function") this.note(`Guard "${this.name}" needs a function.`);
    this.adopt(...madeFrom);
    Object.freeze(this);
  }
}

/** Names a yes/no question; a transition with this guard fires only on yes. */
export function guard<C, P = unknown, E extends ErrorInfo = ErrorInfo>(
  name: string,
  test: GuardHandler<C, P, E>,
): Guard<C, P, E> {
  return new Guard(name, test);
}

/** The opposite of a guard, named "not <guard>". */
export function not<C, P, E extends ErrorInfo>(original: GuardLike<C, P, E>): Guard<C, P, E> {
  const asked = toGuard(original);
  return new Guard(
    `not ${asked.name}`,
    (scope) => {
      const answer = asked.test(scope);
      // An answer from outside code may be any promise-like value, not only a built-in Promise.
      return isThenable(answer) ? invertedLater<E>(answer) : inverted<E>(answer);
    },
    [asked],
  );
}

/** Accepts a Guard or a plain function; a plain function is named after itself. */
export function toGuard<C, P, E extends ErrorInfo>(given: GuardLike<C, P, E>): Guard<C, P, E> {
  return isOwn<Guard<C, P, E>>(given, Guard) ? given : new Guard(handlerName(given, "guard"), given);
}

// ---------------------------------------------------------------------------------
// States: where the machine can be
// ---------------------------------------------------------------------------------

/** What a state does when it is entered and when it is left. */
export interface StateOptions<C, E extends ErrorInfo = ErrorInfo> {
  /** Runs, in order, every time the state is entered. */
  readonly entry?: ActionLike<C, unknown, E> | readonly ActionLike<C, unknown, E>[];
  /** Runs, in order, every time the state is left. */
  readonly exit?: ActionLike<C, unknown, E> | readonly ActionLike<C, unknown, E>[];
}

/** A state that can be left: every state except a final one. */
export type OpenState<C, E extends ErrorInfo = ErrorInfo> = State<C, E, false>;

/**
 * A situation the machine can be in. `F` says, in the type, whether it is a final
 * state, so TypeScript can refuse a transition out of one (`from(done)`).
 */
export class State<C, E extends ErrorInfo = ErrorInfo, F extends boolean = boolean> extends Definition {
  readonly entry: readonly Action<C, unknown, E>[];
  readonly exit: readonly Action<C, unknown, E>[];
  /** A final state ends the machine: nothing leaves it. */
  readonly final: F;

  constructor(name: string, options: StateOptions<C, E>, final: F) {
    super(name, "state");
    this.final = final;
    const behaviour = readBehaviour(options);
    this.entry = behaviour.entry;
    this.exit = behaviour.exit;
    if (behaviour.problem) this.note(`State "${this.name}": ${behaviour.problem}`);
    this.adopt(...this.entry, ...this.exit);
    Object.freeze(this);
  }
}

/** A state, with optional behaviour to run on entry and on exit. */
export function state<C, E extends ErrorInfo = ErrorInfo>(
  name: string,
  options: StateOptions<C, E> = {},
): OpenState<C, E> {
  return new State(name, options, false);
}

/**
 * A state that ends the machine. As in UML, it has no behaviour of its own (no entry,
 * no exit) and nothing leaves it: work done on finishing belongs to the transition
 * that leads into it, as an effect.
 */
export function finalState<C, E extends ErrorInfo = ErrorInfo>(name: string): State<C, E, true> {
  return new State<C, E, true>(name, {}, true);
}

// ---------------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------------

/**
 * For handlers that are not an object, or whose keys cannot even be listed: every action
 * asked for exists, and reports that it has no function, so the machine that uses it is
 * refused at build.
 */
function unreadableActions<C, K extends string, E extends ErrorInfo>(): Readonly<Record<K, Action<C, unknown, E>>> {
  return new Proxy({} as Record<K, Action<C, unknown, E>>, {
    get: (_, key) =>
      typeof key === "string" ? new Action<C, unknown, E>(readable(key), undefined as never) : undefined,
  });
}

/** The object's own keys, and the methods of its class (up to, not including, Object). */
function handlerKeys(handlers: object): string[] {
  const keys = new Set(Object.keys(handlers));
  for (
    let shape = Object.getPrototypeOf(handlers) as object | null;
    shape && shape !== Object.prototype;
    shape = Object.getPrototypeOf(shape) as object | null
  ) {
    for (const key of Object.getOwnPropertyNames(shape)) {
      const found = Object.getOwnPropertyDescriptor(shape, key);
      if (key !== "constructor" && typeof found?.value === "function") keys.add(key);
    }
  }
  return [...keys];
}

/** One handler, or undefined when reading it throws: the action then reports that it needs a function. */
function readHandler<K extends string, H>(handlers: Readonly<Record<K, H>>, key: K): H | undefined {
  try {
    return handlers[key];
  } catch {
    return undefined;
  }
}

/** A method, called on its own object: `this` inside it is still that object. */
function onItsObject<H extends (...parts: never[]) => unknown>(handlers: object, handler: H): H {
  return ((...parts: Parameters<H>) => handler.apply(handlers, parts)) as unknown as H;
}

/** The inverted answer for each outside promise still pending: one subscription per promise. */
const invertedAnswers = new WeakMap<object, Promise<unknown>>();

/**
 * The opposite of a later answer. The same promise asked again (a guard that returns one
 * shared promise) gets the same inverted promise, so a promise that never settles carries
 * one subscription however often it is asked, never one per ask.
 */
function invertedLater<E extends ErrorInfo>(answer: PromiseLike<unknown>): Promise<boolean | Result<boolean, E>> {
  const known = invertedAnswers.get(answer);
  if (known) return known as Promise<boolean | Result<boolean, E>>;
  const later = new Promise<boolean | Result<boolean, E>>((resolve, reject) => {
    whenSettled(answer, (settled) => {
      // Settled: forget it, as every other path does (a thenable asked again gets a fresh answer).
      invertedAnswers.delete(answer);
      if (settled.kind === "rejected") {
        reject(settled.reason);
        return;
      }
      // An answer that cannot be read (a getter that throws) is a fault, as for the guard itself.
      try {
        resolve(inverted<E>(settled.answer));
      } catch (thrown) {
        reject(thrown);
      }
    });
  });
  invertedAnswers.set(answer, later);
  return later;
}

/**
 * The opposite answer: a yes becomes a no. Anything but a yes or a no is passed on
 * unchanged, so the engine reports it as INVALID_HANDLER_RESULT.
 */
function inverted<E extends ErrorInfo>(answer: unknown): boolean | Result<boolean, E> {
  if (typeof answer === "boolean") return !answer;
  const read = readResult(answer);
  if (read?.ok && typeof read.value === "boolean") return ok(!read.value);
  return answer as Result<boolean, E>;
}

/** A state's entry and exit behaviour, read safely: options that throw when read are a noted mistake. */
function readBehaviour<C, E extends ErrorInfo>(
  options: StateOptions<C, E> | null | undefined,
): { entry: readonly Action<C, unknown, E>[]; exit: readonly Action<C, unknown, E>[]; problem: string | null } {
  try {
    const entry = Object.freeze(listOf(options?.entry).map(toAction));
    const exit = Object.freeze(listOf(options?.exit).map(toAction));
    return { entry, exit, problem: null };
  } catch (thrown) {
    return { entry: EMPTY, exit: EMPTY, problem: `its options could not be read (${inWords(thrown)}).` };
  }
}
