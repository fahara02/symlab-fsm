/**
 * Compiler identity, not routing by label.
 *
 * definition source -> monotonic compiler counter -> immutable bigint ID
 *                                                        |
 *                                          native reflection / diagnostics
 *
 * Production builds inject manifest-backed IDs with __atDefinition. Development
 * loading allocates in a shared process compiler session. Deliveries allocate no IDs.
 */
import { fault, success, type Result } from "../result.js";
export type DefinitionKind =
  | "event"
  | "controlEvent"
  | "syncEvent"
  | "stateAction"
  | "transitionAction"
  | "controlAction"
  | "condition"
  | "guard"
  | "state"
  | "stateEvent"
  | "controlValue"
  | "syncLink"
  | "table"
  | "transition"
  | "machine";
export interface DefinitionInfo {
  readonly id: bigint;
  readonly name: string;
  readonly kind: DefinitionKind;
  readonly compiled: boolean;
}
const metadata = Symbol.for("@symlab/fsm/definition");
const counterKey = Symbol.for("@symlab/fsm/compiler-session");
const dependenciesKey = Symbol.for("@symlab/fsm/definition-dependencies");
interface Counter {
  next: bigint;
}
interface Allocation {
  readonly id: bigint;
  readonly rows?: readonly bigint[];
  readonly compiled: boolean;
}
let allocation: Allocation | null = null;
function nextDevelopmentId(): bigint {
  try {
    const descriptor = Reflect.getOwnPropertyDescriptor(globalThis, counterKey);
    let counter =
      descriptor && "value" in descriptor
        ? (descriptor.value as Counter)
        : undefined;
    if (descriptor && (!counter || typeof counter.next !== "bigint")) return 0n;
    if (!counter) {
      counter = { next: 1n }; // Odd instance IDs; 1 and 2 are lifecycle events.
      if (!Reflect.defineProperty(globalThis, counterKey, { value: counter }))
        return 0n;
    }
    counter.next += 2n;
    return counter.next;
  } catch {
    return 0n;
  }
}
/** Internal build output helper. Application source never calls it. */
export function __atDefinition<T>(
  id: bigint,
  rows: readonly bigint[] | undefined,
  create: () => T,
): T {
  const previous = allocation;
  // Static sites have even manifest IDs. Repeated factory invocations are runtime
  // instances: give them process-wide odd IDs instead of reusing a literal ID.
  const key = Symbol.for("@symlab/fsm/compiled-instances");
  let used = Reflect.getOwnPropertyDescriptor(globalThis, key)?.value as
    Set<bigint> | undefined;
  if (!used) {
    used = new Set();
    Reflect.defineProperty(globalThis, key, { value: used });
  }
  const first = !used.has(id);
  used.add(id);
  allocation = {
    id: first ? id : nextDevelopmentId(),
    rows: rows?.map((row) => (first ? row : nextDevelopmentId())),
    compiled: first,
  };
  try {
    return create();
  } finally {
    allocation = previous;
  }
}
export function rowIds(count: number): readonly bigint[] {
  if (allocation?.rows) return allocation.rows;
  return Object.freeze(Array.from({ length: count }, nextDevelopmentId));
}
export abstract class NamedDefinition {
  readonly id: bigint;
  readonly name: string;
  readonly definitionValid: Result<void>;
  protected constructor(
    kind: DefinitionKind,
    name: string,
    explicitId?: bigint,
    compiled = allocation?.compiled ?? false,
  ) {
    this.id = explicitId ?? allocation?.id ?? nextDevelopmentId();
    this.name = typeof name === "string" ? name : "<invalid label>";
    this.definitionValid =
      this.id > 0n && typeof name === "string" && name.trim().length > 0
        ? success(undefined)
        : fault("INVALID_CONFIGURATION", { phase: "configuration" });
    Reflect.defineProperty(this, metadata, {
      value: Object.freeze({
        id: this.id,
        name: this.name,
        kind,
        compiled,
      } satisfies DefinitionInfo),
    });
    Reflect.defineProperty(this, "id", {
      writable: false,
      configurable: false,
    });
    Reflect.defineProperty(this, "name", {
      writable: false,
      configurable: false,
    });
  }
}
export function reflectDefinition(value: object): Result<DefinitionInfo> {
  try {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, metadata);
    if (!descriptor || !("value" in descriptor))
      return fault("INVALID_CONFIGURATION");
    const info = descriptor.value as DefinitionInfo;
    if (
      !info ||
      typeof info.id !== "bigint" ||
      info.id < 1n ||
      typeof info.name !== "string"
    )
      return fault("INVALID_CONFIGURATION");
    return success(info);
  } catch {
    return fault("INVALID_CONFIGURATION");
  }
}
/** Metadata of built-in context operations is explicit; callback source is opaque. */
export function dependsOn<T extends object>(
  handler: T,
  definition: NamedDefinition,
): T {
  Reflect.defineProperty(handler, dependenciesKey, {
    value: Object.freeze([definition]),
  });
  return handler;
}
export function dependenciesOf(
  handler: object | undefined,
): readonly NamedDefinition[] {
  if (!handler) return [];
  const descriptor = Reflect.getOwnPropertyDescriptor(handler, dependenciesKey);
  return descriptor && "value" in descriptor
    ? (descriptor.value as readonly NamedDefinition[])
    : [];
}
export interface StateReference {
  readonly id: bigint;
  readonly name: string;
}
export interface TransitionReference {
  readonly id: bigint;
  readonly name: string;
}
