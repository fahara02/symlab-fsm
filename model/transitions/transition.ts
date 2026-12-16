/**
 * Transitions: the rules of a machine, written the way UML draws an arrow.
 *
 *   source --event [guard] / effects--> target
 *   from(source).on(event).when(guard).do(effects).to(target)
 *
 * Without `.to(...)` a transition is internal: it runs its effects and stays, with no
 * exit and no entry. Each method returns a new transition, so rules can share a start.
 */
import type { ErrorInfo } from "../../core/result.js";
import { type Action, type ActionLike, type Guard, type GuardLike, State, toAction, toGuard } from "../behaviour.js";
import { Definition, isOwn } from "../definition.js";
import { Event } from "../events/event.js";
import { nameOrFallback } from "../name-or-fallback.js";

/** The parts of a transition, as UML names them. */
export interface TransitionParts<C, P, E extends ErrorInfo> {
  readonly sources: readonly State<C, E>[];
  readonly trigger: Event<P>;
  readonly guard: Guard<C, P, E> | null;
  readonly effects: readonly Action<C, P, E>[];
  /** Where the machine goes. `null` means an internal transition: it stays, without exit or entry. */
  readonly target: State<C, E> | null;
  /** How many guards the chain was given: more than one is a mistake (one guard per transition). */
  readonly guardsGiven?: number;
  /** How many targets the chain was given (`.to` calls): more than one is a mistake (one target). */
  readonly targetsGiven?: number;
}

/** A transition of a machine, whatever data its event carries. */
export type AnyTransition<C, E extends ErrorInfo> = Transition<C, unknown, E>;

/**
 * One rule of the machine. Each method returns a new transition and leaves the
 * original unchanged, so a rule reads left to right like the UML arrow it describes.
 */
export class Transition<C, P = unknown, E extends ErrorInfo = ErrorInfo> extends Definition {
  readonly sources: readonly State<C, E>[];
  readonly trigger: Event<P>;
  readonly guard: Guard<C, P, E> | null;
  readonly effects: readonly Action<C, P, E>[];
  readonly target: State<C, E> | null;
  readonly #guardsGiven: number;
  readonly #targetsGiven: number;

  constructor(parts: TransitionParts<C, P, E>) {
    super(transitionName(parts.sources, parts.trigger, parts.target), "transition");
    this.sources = Object.freeze([...parts.sources]);
    this.trigger = parts.trigger;
    this.guard = parts.guard;
    this.effects = Object.freeze([...parts.effects]);
    this.target = parts.target;
    this.#guardsGiven = parts.guardsGiven ?? (parts.guard === null ? 0 : 1);
    this.#targetsGiven = parts.targetsGiven ?? (parts.target === null ? 0 : 1);
    this.#check();
    Object.freeze(this);
  }

  /** True when the machine stays in its state without leaving and re-entering it. */
  get internal(): boolean {
    return this.target === null;
  }

  /**
   * Only take this transition when the guard says yes. A transition has one guard (UML's
   * one guard condition): to ask two things, ask them in one guard. A second `.when` is a
   * definition mistake, never a silent replacement.
   */
  when(condition: GuardLike<C, P, E>): Transition<C, P, E> {
    return new Transition({ ...this.#parts(), guard: toGuard(condition), guardsGiven: this.#guardsGiven + 1 });
  }

  /** Run these effects, in order, between leaving the source and entering the target. */
  do(...effects: readonly ActionLike<C, P, E>[]): Transition<C, P, E> {
    return new Transition({ ...this.#parts(), effects: [...this.effects, ...effects.map(toAction)] });
  }

  /** Move to `target`. Without `.to(...)` the transition is internal. */
  to(target: State<C, E>): Transition<C, P, E> {
    return new Transition({ ...this.#parts(), target, targetsGiven: this.#targetsGiven + 1 });
  }

  #check(): void {
    this.#checkSources();
    if (isOwn(this.trigger, Event)) this.adopt(this.trigger);
    else this.note(`Transition "${this.name}" needs an event.`);
    if (this.target === null || isOwn(this.target, State)) this.adopt(this.target);
    else this.note(`Transition "${this.name}": its target must be a state.`);
    this.adopt(...this.effects, this.guard);
    this.#checkChain();
  }

  /** Each source must be a state this library made, listed once, and none may be final (nothing leaves one). */
  #checkSources(): void {
    if (this.sources.length === 0) this.note("A transition needs at least one source state.");
    const seen = new Set<unknown>();
    for (const source of this.sources) {
      if (seen.has(source)) this.note(`Transition "${this.name}" lists state "${nameOrFallback(source, "?")}" twice.`);
      else if (!isOwn(source, State)) this.note(`Transition "${this.name}": each source must be a state.`);
      else if (source.final) this.note(`Final state "${source.name}" cannot be left.`);
      else this.adopt(source);
      seen.add(source);
    }
  }

  /**
   * A transition has one guard and one target: a second `.when` or `.to` is a mistake, never a
   * silent replacement. Checked here, so the message names the finished rule.
   */
  #checkChain(): void {
    if (this.#guardsGiven > 1) {
      this.note(`Transition "${this.name}" has more than one guard; ask everything in one guard.`);
    }
    if (this.#targetsGiven > 1) this.note(`Transition "${this.name}" has more than one target; give it one \`.to\`.`);
  }

  #parts(): TransitionParts<C, P, E> {
    const { sources, trigger, guard, effects, target } = this;
    return {
      sources,
      trigger,
      guard,
      effects,
      target,
      guardsGiven: this.#guardsGiven,
      targetsGiven: this.#targetsGiven,
    };
  }
}

/**
 * "Power on | Door open --Stop--> (stays)": how a transition is named in errors and logs.
 * A part that is not a named definition shows as "?" (it is reported, never thrown on).
 */
function transitionName(sources: readonly unknown[], trigger: unknown, target: unknown): string {
  const origin = sources.map((source) => nameOrFallback(source, "?")).join(" | ");
  return `${origin} --${nameOrFallback(trigger, "?")}--> ${target === null ? "(stays)" : nameOrFallback(target, "?")}`;
}
