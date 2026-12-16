/**
 * How one machine follows another.
 *
 *   leader completes a step
 *     -> stepFollowers: each follower, in turn, is sent a Notice (the leader's state and data)
 *     -> the follower (Machine.#followStep) takes the paired state, or runs `onUpdate`
 *
 * The leader waits for each follower's answer and lists them all on its own step.
 */
import type { Immutable } from "../../core/data/immutable.js";
import type { ErrorInfo, FsmError, Result } from "../../core/result.js";
import { EMPTY } from "../../core/support/empty.js";
import type { Eventually } from "../../core/support/eventually.js";
import type { Action, State } from "../../model/behaviour.js";
import type { Event } from "../../model/events/event.js";
import type { StepAnswer } from "../contracts/report.js";

/** How a follower pairs the followed machine's states with its own. */
export interface FollowPairing<C, E extends ErrorInfo> {
  readonly pairs: ReadonlyMap<State<C, E>, State<C, E>>;
  readonly onUpdate: readonly Action<C, unknown, E>[];
  /** The event a follower's actions see: "<leader> stepped". */
  readonly event: Event<unknown>;
}

/** What a followed machine tells its followers after each step. */
export interface Notice<C, E extends ErrorInfo> {
  readonly state: State<C, E>;
  readonly data: Immutable<C>;
}

/** A follower as the machine it follows sees it: it takes a step after each of that machine's steps, and stops with it. */
export interface FollowerLink<C, E extends ErrorInfo> {
  follow(notice: Notice<C, E>): Promise<StepAnswer<C, E>>;
  stop(): Promise<Result<void, FsmError>>;
}

/** Each follower takes its step, in turn. With no followers there is nothing to wait for. */
export function stepFollowers<C, E extends ErrorInfo>(
  followers: readonly FollowerLink<C, E>[],
  notice: Notice<C, E>,
): Eventually<readonly StepAnswer<C, E>[]> {
  if (followers.length === 0) return EMPTY;
  return inTurn(followers, notice);
}

async function inTurn<C, E extends ErrorInfo>(
  followers: readonly FollowerLink<C, E>[],
  notice: Notice<C, E>,
): Promise<readonly StepAnswer<C, E>[]> {
  const answers: StepAnswer<C, E>[] = [];
  for (const follower of followers) answers.push(Object.freeze(await follower.follow(notice)));
  return Object.freeze(answers);
}
