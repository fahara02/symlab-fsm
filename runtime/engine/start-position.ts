/**
 * Where a machine begins: idle in its initial state, or running from a checked restore
 * point (no entry actions, time events armed afresh, revision continued).
 */
import type { Immutable } from "../../core/data/immutable.js";
import type { ErrorInfo } from "../../core/result.js";
import type { State } from "../../model/behaviour.js";
import type { Status } from "../contracts/report.js";

/** Where a restored machine starts: a known state, its data, and the revision it reached. */
export interface RestoredStart<C, E extends ErrorInfo> {
  readonly state: State<C, E>;
  readonly data: Immutable<C>;
  readonly revision: number;
}

/** What a machine constructor needs to know about its starting point. */
export interface StartParts<C, E extends ErrorInfo> {
  readonly initial: State<C, E>;
  readonly data: Immutable<C>;
  readonly restore?: RestoredStart<C, E>;
}

/** The machine's starting state, data, revision and status. */
export interface StartPosition<C, E extends ErrorInfo> {
  readonly state: State<C, E>;
  readonly data: Immutable<C>;
  readonly revision: number;
  readonly status: Status;
  readonly restoredStart: boolean;
}

/** Works out where a machine starts: its initial state, or a restored one. */
export function startPosition<C, E extends ErrorInfo>(parts: StartParts<C, E>): StartPosition<C, E> {
  const restored = parts.restore;
  if (!restored) {
    return { state: parts.initial, data: parts.data, revision: 0, status: "idle", restoredStart: false };
  }
  return {
    state: restored.state,
    data: restored.data,
    revision: restored.revision,
    status: restored.state.final ? "final" : "running",
    restoredStart: !restored.state.final,
  };
}
