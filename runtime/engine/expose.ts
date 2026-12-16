/**
 * The public face of a machine: what `machine()` and `follower()` hand out.
 *
 * Its methods are bound, so `const { send } = oven` works, and it shows nothing of the
 * engine: outside code cannot reach `acceptsFollowers` or `addFollower`. The engine behind a face
 * is found again with `engineOf`, which only the builders use (to pair a follower).
 */
import type { ErrorInfo } from "../../core/result.js";
import { isObject } from "../../core/support/shape.js";
import type { StateMachine } from "../contracts/state-machine.js";
import type { Machine } from "./machine.js";

/** The engine behind each face handed out. */
const engines = new WeakMap<object, Machine<unknown, ErrorInfo>>();

/** A machine's public face: frozen, with every method bound to it. */
export function expose<C, E extends ErrorInfo>(machine: Machine<C, E>): StateMachine<C, E> {
  const face: StateMachine<C, E> = {
    name: machine.name,
    start: () => machine.start(),
    stop: () => machine.stop(),
    send: (event, ...rest) => machine.send(event, ...rest),
    can: (event, ...payload) => machine.can(event, ...payload),
    snapshot: () => machine.snapshot(),
    subscribe: (listener) => machine.subscribe(listener),
    describe: () => machine.describe(),
  };
  engines.set(face, machine as unknown as Machine<unknown, ErrorInfo>);
  return Object.freeze(face);
}

/** The engine behind a face made by `expose`, or undefined for anything else. */
export function engineOf<C, E extends ErrorInfo>(face: unknown): Machine<C, E> | undefined {
  return isObject(face) ? (engines.get(face) as Machine<C, E> | undefined) : undefined;
}
