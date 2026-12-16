/**
 * Reflect -> validate -> materialize rows -> index by current state -> inspect.
 * Compilation is pure with respect to application effects and predicate handlers.
 * The shared cache contains derived immutable definitions, never domain state.
 */
import {
  NamedDefinition,
  reflectDefinition,
  type DefinitionInfo,
  type DefinitionKind,
} from "../definitions/identity.js";
import { State, StateEvent } from "../definitions/state.js";
import { StateAction, TransitionAction } from "../definitions/actions.js";
import { Condition, Guard } from "../definitions/predicates.js";
import { ControlEvent, EventObject } from "../definitions/events.js";
import { Transition } from "../definitions/transition.js";
import { TransitionTable } from "../definitions/table.js";
import { fault, success, type ErrorInfo, type Result } from "../result.js";
export type Candidate<C extends object, E extends ErrorInfo> =
  Transition<C, E> | StateEvent<C, E>;
export interface GraphDescription<C extends object, E extends ErrorInfo> {
  readonly name: string;
  readonly id: bigint;
  readonly initial: State<C, E>;
  readonly states: readonly State<C, E>[];
  readonly events: readonly EventObject[];
  readonly objects: readonly DefinitionInfo[];
  readonly outgoing: readonly {
    readonly state: State<C, E>;
    readonly candidates: readonly Candidate<C, E>[];
  }[];
  readonly diagnostics: readonly {
    readonly code: "UNREACHABLE_STATE";
    readonly state: State<C, E>;
  }[];
}
export class CompiledGraph<C extends object, E extends ErrorInfo> {
  readonly description: GraphDescription<C, E>;
  readonly transitions: readonly Transition<C, E>[];
  #states: ReadonlyMap<bigint, State<C, E>>;
  #events: ReadonlyMap<bigint, EventObject>;
  #definitions: ReadonlyMap<bigint, NamedDefinition>;
  #outgoing: ReadonlyMap<bigint, readonly Candidate<C, E>[]>;
  constructor(
    description: GraphDescription<C, E>,
    states: Map<bigint, State<C, E>>,
    events: Map<bigint, EventObject>,
    outgoing: Map<bigint, Candidate<C, E>[]>,
    transitions: Transition<C, E>[],
    definitions: Map<bigint, NamedDefinition>,
  ) {
    this.#definitions = definitions;
    this.description = Object.freeze(description);
    this.#states = states;
    this.#events = events;
    this.#outgoing = outgoing;
    this.transitions = Object.freeze(transitions);
  }
  ownsDefinition(value: NamedDefinition): boolean {
    return this.#definitions.get(value.id) === value;
  }
  ownsState(state: State<C, E>): boolean {
    return this.#states.get(state.id) === state;
  }
  ownsEvent(event: EventObject): boolean {
    return this.#events.get(event.id) === event;
  }
  candidates(state: State<C, E>): readonly Candidate<C, E>[] {
    return this.#outgoing.get(state.id) ?? [];
  }
}
const cache = new WeakMap<object, WeakMap<object, Result<object>>>();
export function compileGraph<C extends object, E extends ErrorInfo>(
  table: TransitionTable<C, E>,
  initial: State<C, E>,
): Result<CompiledGraph<C, E>> {
  const prior = cache.get(table)?.get(initial);
  if (prior)
    return prior.ok ? success(prior.value as CompiledGraph<C, E>) : prior;
  let result: Result<CompiledGraph<C, E>>;
  try {
    result = compile(table, initial);
  } catch {
    result = fault("INVALID_CONFIGURATION", { phase: "configuration" });
  }
  let entries = cache.get(table);
  if (!entries) cache.set(table, (entries = new WeakMap()));
  entries.set(initial, result);
  return result;
}
function compile<C extends object, E extends ErrorInfo>(
  table: TransitionTable<C, E>,
  initial: State<C, E>,
): Result<CompiledGraph<C, E>> {
  const identities = new Map<bigint, NamedDefinition>(),
    objects: DefinitionInfo[] = [];
  const register = (
    object: NamedDefinition,
    kinds: readonly DefinitionKind[],
  ): Result<void> => {
    const info = reflectDefinition(object);
    if (!info.ok) return info;
    if (!object.definitionValid.ok) return object.definitionValid;
    if (!kinds.includes(info.value.kind))
      return fault("INVALID_CONFIGURATION", {
        phase: "configuration",
        definitionId: info.value.id,
      });
    const previous = identities.get(info.value.id);
    if (previous && previous !== object)
      return fault("DUPLICATE_ID", {
        phase: "configuration",
        definitionId: info.value.id,
      });
    if (!previous) {
      identities.set(info.value.id, object);
      objects.push(info.value);
    }
    return success(undefined);
  };
  const tableResult = register(table, ["table"]);
  if (!tableResult.ok) return tableResult;
  if (!table.valid.ok) return table.valid;
  const states = new Map<bigint, State<C, E>>(),
    events = new Map<bigint, EventObject>(),
    outgoing = new Map<bigint, Candidate<C, E>[]>(),
    transitions: Transition<C, E>[] = [];
  const addState = (state: State<C, E>): Result<void> => {
    const result = register(state, ["state"]);
    if (!result.ok) return result;
    if (!state.valid.ok) return state.valid;
    if (!states.has(state.id)) {
      states.set(state.id, state);
      outgoing.set(state.id, []);
    }
    return success(undefined);
  };
  const addEvent = (event: EventObject): Result<void> => {
    const result = register(event, ["event", "controlEvent", "syncEvent"]);
    if (result.ok) events.set(event.id, event);
    return result;
  };
  const addBehavior = (
    behavior:
      | StateAction<C, E>
      | TransitionAction<C, E>
      | Condition<C, E>
      | Guard<C, E>,
    roles: readonly DefinitionKind[],
  ): Result<void> => {
    const result = register(behavior, roles);
    if (!result.ok) return result;
    if (!behavior.valid.ok) return behavior.valid;
    for (const dependency of behavior.dependencies) {
      const checked = register(dependency, ["controlValue"]);
      if (!checked.ok) return checked;
    }
    return success(undefined);
  };
  for (let index = 0; index < table.rows.length; index++) {
    const [from, event, condition, guard, target, actions] = table.rows[index]!;
    const sources = Array.isArray(from) ? from : [from];
    if (!sources.length || new Set(sources).size !== sources.length)
      return fault("INVALID_CONFIGURATION");
    for (const source of sources) {
      const checked = addState(source);
      if (!checked.ok) return checked;
    }
    if (target !== null) {
      const checked = addState(target);
      if (!checked.ok) return checked;
    }
    const eventResult = addEvent(event);
    if (!eventResult.ok) return eventResult;
    const conditionResult = addBehavior(condition, ["condition"]);
    if (!conditionResult.ok) return conditionResult;
    const guardResult = addBehavior(guard, ["guard"]);
    if (!guardResult.ok) return guardResult;
    for (const action of actions) {
      const checked = addBehavior(action, [
        "transitionAction",
        "controlAction",
      ]);
      if (!checked.ok) return checked;
    }
    const row = new Transition(
      table.rowIds[index]!,
      sources,
      event,
      condition,
      guard,
      target,
      actions,
      objects[0]!.compiled,
    );
    const registered = register(row, ["transition"]);
    if (!registered.ok) return registered;
    transitions.push(row);
    for (const source of sources) {
      if (source.final)
        return fault("INVALID_CONFIGURATION", {
          phase: "configuration",
          state: source.name,
        });
      outgoing.get(source.id)!.push(row);
    }
  }
  if (!table.rows.length) {
    const checked = addState(initial);
    if (!checked.ok) return checked;
  }
  if (states.get(initial.id) !== initial)
    return fault("UNKNOWN_STATE", {
      phase: "configuration",
      state: initial.name,
    });
  for (const state of states.values()) {
    if (
      state.final &&
      (state.entry.length || state.exit.length || state.events.length)
    )
      return fault("INVALID_CONFIGURATION", {
        phase: "configuration",
        state: state.name,
      });
    for (const action of [...state.entry, ...state.exit]) {
      const checked = addBehavior(action, ["stateAction"]);
      if (!checked.ok) return checked;
    }
    for (const behavior of state.events) {
      if (behavior instanceof ControlEvent) {
        const checked = addEvent(behavior);
        if (!checked.ok) return checked;
        const ms = behavior.timing?.everyMs ?? behavior.timing?.afterMs;
        if (
          behavior.timing &&
          (ms === undefined ||
            !Number.isSafeInteger(ms) ||
            ms < 0 ||
            ms > 2147483647 ||
            (behavior.timing.everyMs !== undefined && ms === 0))
        )
          return fault("INVALID_CONFIGURATION", {
            phase: "configuration",
            state: state.name,
          });
      } else {
        const checked = register(behavior, ["stateEvent"]);
        if (!checked.ok) return checked;
        if (!behavior.valid.ok) return behavior.valid;
        const registered = addEvent(behavior.event);
        if (!registered.ok) return registered;
        for (const action of behavior.actions) {
          const actionResult = addBehavior(action, ["stateAction"]);
          if (!actionResult.ok) return actionResult;
        }
        outgoing.get(state.id)!.push(behavior);
      }
    }
    Object.freeze(outgoing.get(state.id));
  }
  const reachable = new Set<bigint>([initial.id]),
    pending = [initial];
  for (let head = 0; head < pending.length; head++)
    for (const candidate of outgoing.get(pending[head]!.id)!) {
      if (
        candidate instanceof Transition &&
        candidate.target &&
        !reachable.has(candidate.target.id)
      ) {
        reachable.add(candidate.target.id);
        pending.push(candidate.target);
      }
    }
  const stateList = Object.freeze([...states.values()]);
  const description: GraphDescription<C, E> = {
    name: table.name,
    id: table.id,
    initial,
    states: stateList,
    events: Object.freeze([...events.values()]),
    objects: Object.freeze(objects),
    outgoing: Object.freeze(
      stateList.map((state) =>
        Object.freeze({ state, candidates: outgoing.get(state.id)! }),
      ),
    ),
    diagnostics: Object.freeze(
      stateList
        .filter((state) => !reachable.has(state.id))
        .map((state) =>
          Object.freeze({ code: "UNREACHABLE_STATE" as const, state }),
        ),
    ),
  };
  return success(
    new CompiledGraph(
      description,
      states,
      events,
      outgoing,
      transitions,
      identities,
    ),
  );
}
