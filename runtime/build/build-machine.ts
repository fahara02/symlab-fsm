/**
 * Building a machine: check everything first, then construct.
 *
 * `machine()` never returns a half-built machine, and never throws. It collects every
 * mistake in the definition and reports them together as one INVALID_DEFINITION, so a
 * definition is fixed in one pass.
 */
import type { Immutable } from "../../core/data/immutable.js";
import { type DataError, sealData } from "../../core/data/plain.js";
import { type ErrorInfo, ok, type Result } from "../../core/result.js";
import { EMPTY } from "../../core/support/empty.js";
import { inWords } from "../../core/support/in-words.js";
import { listOf } from "../../core/support/list.js";
import { isObject } from "../../core/support/shape.js";
import type { State } from "../../model/behaviour.js";
import { nameProblems } from "../../model/definition.js";
import type { AnyTransition } from "../../model/transitions/transition.js";
import type { MachineOptions } from "../contracts/options.js";
import { expose } from "../engine/expose.js";
import type { RestoredStart } from "../engine/start-position.js";
import { type BuildResult, buildSafely, invalidDefinition } from "./build-result.js";
import { definitionProblems } from "./checks.js";
import { construct } from "./construct.js";
import { rulesOf } from "./rules-of.js";
import { settingProblems, settingsOf } from "./settings.js";
import { statesOf } from "./states-of.js";

/**
 * Builds a machine from its initial state, its data and its rules.
 * Every mistake in the definition is reported at once, as INVALID_DEFINITION.
 */
export function machine<C, E extends ErrorInfo = ErrorInfo>(
  name: string,
  options: MachineOptions<C, E>,
): BuildResult<C, E> {
  return buildSafely(name, () => {
    if (!isObject(options)) return invalidDefinition(name, ["The options must be an object."]);
    // Each option read once, by name (the rules are copied by rulesOf), as follower() does.
    const { initial, transitions, context, scheduler, receipts, timeoutMs, maxWaiting, onListenerError, restore } =
      options;
    const rules = rulesOf(listOf(transitions));
    const data = sealData(context, "context");
    const settings = settingsOf<C, E>({ scheduler, receipts, timeoutMs, maxWaiting, onListenerError });
    const restored = restoreOutcome<C, E>(name, restore, initial, rules);
    const problems = [
      ...nameProblems(name, "machine"),
      ...definitionProblems(initial, rules),
      ...(data.ok ? [] : [data.error.message]),
      ...settingProblems(settings),
      ...restored.problems,
    ];
    if (problems.length > 0 || !data.ok) return invalidDefinition(name, problems);
    const states = (): readonly State<C, E>[] => statesOf(initial, rules);
    const created = construct<C, E>({
      name,
      initial,
      data: data.value as Immutable<C>,
      rules,
      settings,
      follows: null,
      restore: restored.restored,
      states,
    });
    return ok(expose(created));
  });
}

/** What a `restore` option says: the problems found, or the checked starting point. */
interface RestoreOutcome<C, E extends ErrorInfo> {
  readonly problems: readonly string[];
  readonly restored: RestoredStart<C, E> | undefined;
}

/** The parts of `restore` read once, or why they could not be read. */
interface RestoreFields {
  readonly stateName: unknown;
  readonly context: unknown;
  readonly revision: unknown;
}

/** Checks `restore` as strictly as any input: a known state name, plain data, a whole revision. */
function restoreOutcome<C, E extends ErrorInfo>(
  machineName: string,
  restore: unknown,
  initial: State<C, E>,
  rules: readonly AnyTransition<C, E>[],
): RestoreOutcome<C, E> {
  if (restore === undefined) return { problems: EMPTY, restored: undefined };
  if (!isObject(restore)) {
    return { problems: ["`restore` must be an object with state, context and revision."], restored: undefined };
  }
  const read = readRestoreFields(restore);
  if (!read.ok) return { problems: [read.problem], restored: undefined };
  const { stateName, context, revision } = read.fields;
  const data = sealData(context as C, "context");
  const found = findNamedState(initial, rules, stateName);
  const problems = restoreProblems({
    machineName,
    stateName,
    revision,
    dataMessage: data.ok ? null : data.error.message,
    found: found !== undefined,
  });
  const restored = restorePoint<C, E>(data, found, revision);
  if (problems.length > 0 || !restored) return { problems, restored: undefined };
  return { problems, restored };
}

type RestoreRead =
  { readonly ok: true; readonly fields: RestoreFields } | { readonly ok: false; readonly problem: string };

/** Reads `restore.state`, `restore.context` and `restore.revision` once, safely. */
function readRestoreFields(restore: Record<string, unknown>): RestoreRead {
  try {
    return {
      ok: true,
      fields: { stateName: restore.state, context: restore.context, revision: restore.revision },
    };
  } catch (thrown) {
    return { ok: false, problem: `\`restore\` could not be read (${inWords(thrown)}).` };
  }
}

interface RestoreProblemInputs {
  readonly machineName: string;
  readonly stateName: unknown;
  readonly revision: unknown;
  readonly dataMessage: string | null;
  readonly found: boolean;
}

function restoreProblems(inputs: RestoreProblemInputs): string[] {
  const problems: string[] = [];
  const named = isStateName(inputs.stateName);
  if (!named) problems.push("`restore.state` must be a state name.");
  if (!isWholeRevision(inputs.revision)) problems.push("`restore.revision` must be a whole number from 0 up.");
  if (named && !inputs.found) {
    problems.push(`\`restore.state\` "${String(inputs.stateName)}" is not a state of "${inputs.machineName}".`);
  }
  if (inputs.dataMessage !== null) problems.push(inputs.dataMessage);
  return problems;
}

function isStateName(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isWholeRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function restorePoint<C, E extends ErrorInfo>(
  data: Result<Immutable<C>, DataError>,
  found: State<C, E> | undefined,
  revision: unknown,
): RestoredStart<C, E> | undefined {
  if (!data.ok || !found || typeof revision !== "number") return undefined;
  return { state: found, data: data.value, revision };
}

/** The state with this name, when the definition is sound enough to list its states. */
function findNamedState<C, E extends ErrorInfo>(
  initial: State<C, E>,
  rules: readonly AnyTransition<C, E>[],
  name: unknown,
): State<C, E> | undefined {
  if (typeof name !== "string") return undefined;
  try {
    return statesOf(initial, rules).find((state) => state.name === name);
  } catch {
    return undefined;
  }
}
