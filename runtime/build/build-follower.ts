/**
 * Building a follower: the same checks as `machine()` (runtime/build/checks.ts), plus
 * the pairing of the followed machine's states with the follower's own.
 */
import { type ErrorInfo, ok } from "../../core/result.js";
import { listOf } from "../../core/support/list.js";
import { isObject } from "../../core/support/shape.js";
import { State, toAction } from "../../model/behaviour.js";
import { isOwn, nameProblems } from "../../model/definition.js";
import { event } from "../../model/events/event.js";
import { type AnyTransition, Transition } from "../../model/transitions/transition.js";
import type { FollowerOptions } from "../contracts/options.js";
import { engineOf, expose } from "../engine/expose.js";
import type { FollowPairing } from "../engine/follow.js";
import type { Machine } from "../engine/machine.js";
import { type BuildResult, buildSafely, invalidDefinition } from "./build-result.js";
import { definitionProblems } from "./checks.js";
import { construct } from "./construct.js";
import { rulesOf } from "./rules-of.js";
import { settingProblems, settingsOf } from "./settings.js";
import { statesOf } from "./states-of.js";

/** The parts of a follower that its own checks look at. */
interface FollowerParts<C, E extends ErrorInfo> {
  readonly options: FollowerOptions<C, E>;
  readonly pairs: ReadonlyMap<unknown, State<C, E>>;
  readonly initial: State<C, E> | undefined;
  readonly rules: readonly AnyTransition<C, E>[];
  readonly leader: Machine<C, E>;
  /** The follower's own time limit for its handlers. */
  readonly timeoutMs: number;
}

/**
 * Builds a machine that mirrors another: while it is in one of its states, the
 * follower is in the paired state, and its data is a copy of the other's data.
 * It may also have rules of its own; the next step it follows wins.
 */
export function follower<C, E extends ErrorInfo = ErrorInfo>(
  name: string,
  options: FollowerOptions<C, E>,
): BuildResult<C, E> {
  return buildSafely(name, () => {
    if (!isObject(options)) return invalidDefinition(name, ["The options must be an object."]);
    const given = readOnce(options);
    const shapeProblem = followerShapeProblem(given);
    if (shapeProblem) return invalidDefinition(name, [shapeProblem]);
    const leader = engineOf<C, E>(given.of) as Machine<C, E>; // checked by followerShapeProblem
    // Checked now for the clearest error; `addFollower` checks again, since outside code
    // that runs during the checks (a Proxy trap, an index getter) could start the machine.
    const ready = leader.acceptsFollowers();
    if (!ready.ok) return ready;
    const pairs = new Map(given.states.map(([theirs, mine]) => [theirs, mine] as const));
    const initial = pairs.get(leader.snapshot().state);
    const rules = rulesOf(listOf(given.transitions));
    const onUpdate = Object.freeze(listOf(given.onUpdate).map(toAction));
    const settings = settingsOf<C, E>(given);
    const problems = [
      ...nameProblems(name, "machine"),
      ...followerProblems({ options: given, pairs, initial, rules, leader, timeoutMs: settings.timeoutMs }),
      // toAction wraps anything that is not an action this library made, so each one reports itself.
      ...onUpdate.flatMap((action) => action.problems),
      ...settingProblems(settings),
    ];
    // A paired initial state is checked as a pair and as the initial state: list each problem once.
    if (problems.length > 0 || !initial) return invalidDefinition(name, [...new Set(problems)]);
    const pairing: FollowPairing<C, E> = { pairs, onUpdate, event: event(`${leader.name} stepped`) };
    const data = leader.snapshot().context;
    const follows = { machine: leader.name, pairs };
    const states = (): readonly State<C, E>[] => followerStates(pairs, initial, rules);
    const created = construct<C, E>({ name, initial, data, rules, settings, follows, states });
    const registered = leader.addFollower(created, pairing);
    return registered.ok ? ok(expose(created)) : registered;
  });
}

/**
 * The options, each read once and the pairs copied (the rules are copied by `rulesOf`):
 * a getter that answers differently on a later read cannot slip past the checks.
 */
function readOnce<C, E extends ErrorInfo>(options: FollowerOptions<C, E>): FollowerOptions<C, E> {
  // Read by name, as machine() does: an options object may keep its fields on a prototype.
  const { of, states, transitions, onUpdate, scheduler, receipts, timeoutMs, maxWaiting, onListenerError } = options;
  const copied: unknown = Array.isArray(states)
    ? states.map((pair: unknown) => (Array.isArray(pair) ? Object.freeze([pair[0], pair[1]]) : pair))
    : states;
  const given = {
    of,
    states: copied as FollowerOptions<C, E>["states"],
    transitions,
    onUpdate,
    scheduler,
    receipts,
    timeoutMs,
    maxWaiting,
    onListenerError,
  };
  return Object.freeze(given);
}

/** What is wrong with a follower's options before anything else can be checked, if anything. */
function followerShapeProblem<C, E extends ErrorInfo>(options: FollowerOptions<C, E>): string | null {
  if (engineOf(options.of) === undefined) return "`of` must be a machine made by machine() or follower().";
  if (!Array.isArray(options.states)) return "`states` must be a list of [their state, my state] pairs.";
  const bracketed = options.states.every((pair) => Array.isArray(pair));
  if (!bracketed) return "Each pair in `states` must be [their state, my state].";
  return null;
}

/** Everything wrong with a follower's pairs and rules, besides what every machine is checked for. */
function followerProblems<C, E extends ErrorInfo>({
  options,
  pairs,
  initial,
  rules,
  leader,
  timeoutMs,
}: FollowerParts<C, E>): string[] {
  const problems = [...pairProblems(options.states), ...waitProblems(timeoutMs, leader)];
  if (!initial) return [...problems, `The initial state of "${leader.name}" must be paired.`];
  const paired = [...pairs.values()].filter((mine) => isOwn(mine, State));
  return [
    ...problems,
    ...rules.filter((rule) => isOwn(rule, Transition) && rule.target?.final).map(intoFinal),
    ...definitionProblems(initial, rules, paired, true),
  ];
}

/** Everything wrong with the state pairs: not states, or one of the leader's states paired twice. */
function pairProblems<C, E extends ErrorInfo>(pairs: FollowerOptions<C, E>["states"]): string[] {
  const problems: string[] = [];
  const paired = new Set<unknown>();
  for (const [theirs, mine] of pairs) {
    if (paired.has(theirs) && isOwn(theirs, State)) problems.push(`"${theirs.name}" is paired twice.`);
    paired.add(theirs);
    if (!isOwn(theirs, State) || !isOwn(mine, State)) {
      problems.push("Each pair must be [their state, my state].");
    } else {
      problems.push(...theirs.problems, ...mine.problems);
      if (mine.final) problems.push(`"${mine.name}" is a final state: a follower never ends (README section 7).`);
    }
  }
  return problems;
}

/**
 * A machine waits for its followers' steps, so a follower with no time limit could hold
 * up one that has a limit for ever: that is refused.
 */
function waitProblems<C, E extends ErrorInfo>(timeoutMs: number, leader: Machine<C, E>): string[] {
  if (timeoutMs !== Infinity || !Number.isFinite(leader.timeoutMs)) return [];
  return [`\`timeoutMs\` must be finite: "${leader.name}" waits for its followers, and has a limit of its own.`];
}

/** A follower's own transition into a final state: refused, since a follower never ends. */
function intoFinal<C, E extends ErrorInfo>(rule: AnyTransition<C, E>): string {
  return `Transition "${rule.name}" leads into a final state: a follower never ends (README section 7).`;
}

/** The states a follower's diagram shows: the paired ones, then any its own rules add. */
function followerStates<C, E extends ErrorInfo>(
  pairs: ReadonlyMap<unknown, State<C, E>>,
  initial: State<C, E>,
  rules: readonly AnyTransition<C, E>[],
): State<C, E>[] {
  return [...new Set([...pairs.values(), ...statesOf(initial, rules)])];
}
