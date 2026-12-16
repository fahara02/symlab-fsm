/**
 * Building a machine: check everything first, then construct.
 *
 * `machine()` never returns a half-built machine, and never throws. It collects every
 * mistake in the definition and reports them together as one INVALID_DEFINITION, so a
 * definition is fixed in one pass.
 */
import type { Immutable } from "../../core/data/immutable.js";
import { sealData } from "../../core/data/plain.js";
import { type ErrorInfo, ok } from "../../core/result.js";
import { listOf } from "../../core/support/list.js";
import { isObject } from "../../core/support/shape.js";
import type { State } from "../../model/behaviour.js";
import { nameProblems } from "../../model/definition.js";
import type { MachineOptions } from "../contracts/options.js";
import { expose } from "../engine/expose.js";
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
    const { initial, transitions, context, scheduler, receipts, timeoutMs } = options;
    const rules = rulesOf(listOf(transitions));
    const data = sealData(context, "context");
    const settings = settingsOf<C, E>({ scheduler, receipts, timeoutMs });
    const problems = [
      ...nameProblems(name, "machine"),
      ...definitionProblems(initial, rules),
      ...(data.ok ? [] : [data.error.message]),
      ...settingProblems(settings),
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
      states,
    });
    return ok(expose(created));
  });
}
