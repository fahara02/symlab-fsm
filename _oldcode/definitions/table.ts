/**
 * Canonical six-column source language. Every row becomes one Transition object.
 * Validate original row width before copying: extra columns must never disappear.
 */
import { NamedDefinition, rowIds } from "./identity.js";
import { fault, success, type ErrorInfo, type Result } from "../result.js";
import type { State } from "./state.js";
import type { EventObject } from "./events.js";
import type { Condition, Guard } from "./predicates.js";
import type { TransitionAction } from "./actions.js";
export type TransitionRow<
  C extends object,
  E extends ErrorInfo = never,
> = readonly [
  from: State<C, E> | readonly State<C, E>[],
  event: EventObject,
  condition: Condition<C, E>,
  guard: Guard<C, E>,
  target: State<C, E> | null,
  actions: readonly TransitionAction<C, E>[],
];
export class TransitionTable<
  C extends object,
  E extends ErrorInfo = never,
> extends NamedDefinition {
  readonly rows: readonly TransitionRow<C, E>[];
  readonly rowIds: readonly bigint[];
  readonly valid: Result<void>;
  constructor(name: string, rows: readonly TransitionRow<C, E>[]) {
    super("table", name);
    try {
      if (
        !Array.isArray(rows) ||
        rows.some((row) => !Array.isArray(row) || row.length !== 6)
      ) {
        this.rows = [];
        this.rowIds = [];
        this.valid = fault("INVALID_CONFIGURATION");
      } else {
        this.rowIds = Object.freeze([...rowIds(rows.length)]);
        this.rows = Object.freeze(
          rows.map(
            (row) =>
              Object.freeze([
                Array.isArray(row[0]) ? Object.freeze([...row[0]]) : row[0],
                row[1],
                row[2],
                row[3],
                row[4],
                Object.freeze([...row[5]]),
              ]) as TransitionRow<C, E>,
          ),
        );
        this.valid =
          this.rowIds.length === rows.length
            ? success(undefined)
            : fault("INVALID_CONFIGURATION");
      }
    } catch {
      this.rows = [];
      this.rowIds = [];
      this.valid = fault("INVALID_CONFIGURATION");
    }
    Object.freeze(this);
  }
}
export function transitionTable<C extends object, E extends ErrorInfo = never>(
  name: string,
  rows: readonly TransitionRow<C, E>[],
): TransitionTable<C, E> {
  return new TransitionTable(name, rows);
}
