/**
 * Copy-on-write drafts: what an action gets when it looks at `context`.
 *
 * The action is handed a Proxy over the machine's sealed data. Reading copies nothing;
 * changing an object or array copies that one object, shallowly, and leaves every part
 * not touched shared with the machine's sealed data. On success the draft is sealed once,
 * checking only what changed; untouched sealed parts cost no check and no copy.
 *
 * The data the machine keeps never holds a Proxy: a seal walks the draft's own copies and
 * changed values, and freezes plain results. A failed action just discards the draft.
 */
import { err, ok, type Result } from "../result.js";
import { article } from "../support/article.js";
import { inWords } from "../support/in-words.js";
import { isObject } from "../support/shape.js";
import type { Immutable } from "./immutable.js";
import type { DataError } from "./plain.js";
import { DataRefusal, heightOfSealed, MAX_DEPTH, rememberSealedHeight, walkValue } from "./walk.js";

/** One sealed object or array in a draft, with its proxy, lazy copy and cached children. */
class DraftNode {
  readonly source: object;
  readonly isArray: boolean;
  readonly proxy: object;
  copy: Record<string, unknown> | unknown[] | undefined;
  readonly changed = new Set<string | symbol>();
  readonly nodes = new Map<string | symbol, DraftNode>();

  constructor(source: object) {
    this.source = source;
    this.isArray = Array.isArray(source);
    this.proxy = createProxy(this);
  }

  /** Makes the shallow copy this object changes will land in, the first time it is changed. */
  ensureCopy(): void {
    if (this.copy !== undefined) return;
    if (this.isArray) {
      this.copy = (this.source as unknown[]).slice();
      return;
    }
    const copy: Record<string, unknown> = {};
    const source = this.source as Record<string, unknown>;
    for (const key of Object.keys(source)) copy[key] = source[key];
    this.copy = copy;
  }

  /** The value stored for `key` in the copy or the sealed source. */
  raw(key: string | symbol): unknown {
    return (this.copy ?? this.source)[key as keyof object];
  }
}

/** The node behind a proxy's target, read without allocating closures per proxy. */
const NODE_KEY: unique symbol = Symbol("draft node");
interface DraftTarget {
  [NODE_KEY]?: DraftNode;
}

const draftHandler: ProxyHandler<object> = {
  get: (target, key, receiver) => (key === NODE_KEY ? nodeOf(target) : getProperty(nodeOf(target), key, receiver)),
  set: (target, key, value) => {
    setProperty(nodeOf(target), key, value);
    return true;
  },
  deleteProperty: (target, key) => deleteProperty(nodeOf(target), key),
  has: (target, key) => {
    const node = nodeOf(target);
    return key in (node.copy ?? node.source);
  },
  ownKeys: (target) => {
    const node = nodeOf(target);
    return Reflect.ownKeys(node.copy ?? node.source);
  },
  getOwnPropertyDescriptor: (target, key) => describeProperty(nodeOf(target), key),
  defineProperty: (target, key, descriptor) => {
    if (!("value" in descriptor)) return false;
    setProperty(nodeOf(target), key, descriptor.value);
    return true;
  },
};

function nodeOf(target: object): DraftNode {
  return (target as DraftTarget)[NODE_KEY] as DraftNode;
}

/** A node's proxy: reading is lazy, changing copies the object on first write. */
function createProxy(node: DraftNode): object {
  const target = (node.isArray ? [] : {}) as DraftTarget;
  target[NODE_KEY] = node;
  return new Proxy(target, draftHandler);
}

/** Reads one property through a draft proxy, making a child node only for a plain object. */
function getProperty(node: DraftNode, key: string | symbol, receiver: object): unknown {
  if (node.isArray && key === "length") return (node.copy ?? (node.source as unknown[])).length;
  const known = node.nodes.get(key);
  if (known) return known.proxy;
  const view = node.copy ?? node.source;
  if (!Object.prototype.hasOwnProperty.call(view, key)) return Reflect.get(view, key, receiver);
  return materialize(node, key, (view as Record<PropertyKey, unknown>)[key]);
}

/** The proxy (or raw value) an own property read hands back, caching a node for objects. */
function materialize(node: DraftNode, key: string | symbol, raw: unknown): unknown {
  const known = nodeFrom(raw);
  if (known) return known.proxy;
  if (!isObject(raw)) return raw;
  const unchanged = node.copy === undefined || !node.changed.has(key);
  const child = unchanged ? new DraftNode(raw) : wrappedNode(key, raw, node);
  if (!child) return raw;
  node.nodes.set(key, child);
  return child.proxy;
}

/** The node behind a draft proxy (or a node already unwrapped), or undefined for any other value. */
function nodeFrom(value: unknown): DraftNode | undefined {
  if (value instanceof DraftNode) return value;
  if (!isObject(value)) return undefined;
  try {
    const node: unknown = (value as DraftTarget)[NODE_KEY];
    return node instanceof DraftNode ? node : undefined;
  } catch {
    return undefined;
  }
}

/** A newly assigned object, wrapped in a node only once it passes the plain-data checks. */
function wrappedNode(key: string | symbol, raw: object, parent: DraftNode): DraftNode | undefined {
  const sealed = sealSingle(raw);
  if (!sealed) return undefined;
  const node = new DraftNode(sealed);
  parent.nodes.set(key, node);
  return node;
}

/** A sealed copy of a newly assigned value, or undefined when it is not plain data. */
function sealSingle(raw: object): object | undefined {
  try {
    const walked = walkValue(raw, 0, new Set());
    return walked instanceof DataRefusal || !isObject(walked) ? undefined : walked;
  } catch {
    return undefined;
  }
}

/** Writes one property into the copy, copying the object first. */
function setProperty(node: DraftNode, key: string | symbol, value: unknown): void {
  if (node.isArray && key === "length") {
    setArrayLength(node, value);
    return;
  }
  node.ensureCopy();
  const stored = unwrap(value);
  const copy = node.copy as Record<PropertyKey, unknown>;
  if (key === "__proto__") {
    Object.defineProperty(copy, key, { value: stored, writable: true, enumerable: true, configurable: true });
  } else {
    copy[key] = stored;
  }
  node.changed.add(key);
  node.nodes.delete(key);
}

/** Unwraps a draft proxy or node to its node, so no Proxy can ever be stored in the data. */
function unwrap(value: unknown): unknown {
  return nodeFrom(value) ?? value;
}

/** Array length assignment: keeps JS semantics (shorter removes items; longer leaves holes). */
function setArrayLength(node: DraftNode, value: unknown): void {
  node.ensureCopy();
  const copy = node.copy as unknown[];
  copy.length = value as number;
  node.changed.add("length");
  for (const key of [...node.nodes.keys()]) {
    if (typeof key === "string" && /^\d+$/.test(key) && Number(key) >= copy.length) node.nodes.delete(key);
  }
}

function deleteProperty(node: DraftNode, key: string | symbol): boolean {
  if (node.isArray && key === "length") return false;
  node.ensureCopy();
  const deleted = Reflect.deleteProperty(node.copy as object, key);
  node.changed.add(key);
  node.nodes.delete(key);
  return deleted;
}

function describeProperty(node: DraftNode, key: string | symbol): PropertyDescriptor | undefined {
  if (node.isArray && key === "length") {
    return {
      value: (node.copy ?? (node.source as unknown[])).length,
      writable: true,
      enumerable: false,
      configurable: false,
    };
  }
  const descriptor = Reflect.getOwnPropertyDescriptor(node.copy ?? node.source, key);
  if (!descriptor) return undefined;
  return {
    value: getProperty(node, key, node.proxy),
    writable: true,
    enumerable: descriptor.enumerable,
    configurable: true,
  };
}

/** A draft of sealed data: its proxy value, and the one call that seals what changed. */
export interface Draft<T> {
  readonly value: T;
  seal(label: string): Result<Immutable<T>, DataError>;
}

/** A draft over an object or array: its proxy value, and the one call that seals what changed. */
class OpenedDraft<T> implements Draft<T> {
  readonly value: T;
  readonly #root: DraftNode;
  #settled: Result<Immutable<T>, DataError> | undefined;

  constructor(root: DraftNode) {
    this.#root = root;
    this.value = root.proxy as T;
  }

  seal(label: string): Result<Immutable<T>, DataError> {
    this.#settled ??= new DraftCommit().seal(this.#root, label) as Result<Immutable<T>, DataError>;
    return this.#settled;
  }
}

/** Opens a lazy copy-on-write draft over already sealed data. */
export function openDraft<T>(data: Immutable<T>): Draft<T> {
  if (!isObject(data)) return { value: data as T, seal: () => ok(data) };
  return new OpenedDraft<T>(new DraftNode(data));
}

/** One value on its way out of a draft: the sealed value and its object nesting height. */
interface Piece {
  readonly value: unknown;
  readonly height: number;
}

type PieceResult = Result<Piece, DataError>;

/** Seals one draft root, checking changed values and reusing untouched sealed parts. */
class DraftCommit {
  readonly #visiting = new Set<DraftNode>();
  readonly #seen = new Set<object>();

  seal(root: DraftNode, label: string): Result<unknown, DataError> {
    try {
      const result = this.#node(root, label, 0);
      return result.ok ? ok(result.value.value) : result;
    } catch (thrown) {
      return refuse(label, `could not be read (${inWords(thrown)})`);
    }
  }

  #node(node: DraftNode, path: string, depth: number): PieceResult {
    if (depth >= MAX_DEPTH) return refuse(path, `is nested more than ${MAX_DEPTH} levels deep`);
    if (!needsWork(node)) return this.#reuse(node.source, path, depth);
    if (this.#visiting.has(node)) return refuse(path, "refers back to itself (a circular reference)");
    this.#visiting.add(node);
    try {
      return node.isArray ? this.#array(node, path, depth) : this.#object(node, path, depth);
    } finally {
      this.#visiting.delete(node);
    }
  }

  /** A sealed object or array that was not changed: shared as it is, after a depth check. */
  #reuse(value: object, path: string, depth: number): PieceResult {
    const height = heightOfSealed(value) ?? 1;
    if (depth + height <= MAX_DEPTH) return ok({ value, height });
    const walked = walkValue(value, depth, new Set());
    if (walked instanceof DataRefusal) return refusal(walked, path);
    return ok({ value: walked, height: heightOfSealed(walked) ?? 1 });
  }

  #object(node: DraftNode, path: string, depth: number): PieceResult {
    const view = (node.copy ?? node.source) as Record<string, unknown>;
    if (hasOwnSymbol(node, view)) return refuse(path, "has symbol keys");
    const out: Record<string, unknown> = {};
    let height = 1;
    for (const key of Object.keys(view)) {
      if (key === "__proto__") return refuse(`${path}.${key}`, "is a reserved name");
      const result = this.#entry(node, key, `${path}.${key}`, depth + 1);
      if (!result.ok) return result;
      out[key] = result.value.value;
      height = Math.max(height, 1 + result.value.height);
    }
    Object.freeze(out);
    if (depth > 0) rememberSealedHeight(out, height);
    return ok({ value: out, height });
  }

  #array(node: DraftNode, path: string, depth: number): PieceResult {
    const view = (node.copy ?? node.source) as unknown[];
    const length = view.length;
    if (Reflect.ownKeys(view).length !== length + 1) return refuse(path, "has holes or extra properties");
    const out: unknown[] = new Array<unknown>(length);
    let height = 1;
    for (let index = 0; index < length; index++) {
      const key = String(index);
      const childPath = `${path}[${index}]`;
      if (!Object.prototype.hasOwnProperty.call(view, key)) return refuse(childPath, "is a hole");
      const result = this.#entry(node, key, childPath, depth + 1);
      if (!result.ok) return result;
      out[index] = result.value.value;
      height = Math.max(height, 1 + result.value.height);
    }
    Object.freeze(out);
    if (depth > 0) rememberSealedHeight(out, height);
    return ok({ value: out, height });
  }

  /** A changed object's property: scalar unchanged keys are copied straight across. */
  #entry(node: DraftNode, key: string, path: string, depth: number): PieceResult {
    const child = node.nodes.get(key);
    if (child) return this.#node(child, path, depth);
    const raw = ((node.copy ?? node.source) as Record<string, unknown>)[key];
    if (raw instanceof DraftNode) return this.#node(raw, path, depth);
    if (!node.changed.has(key)) {
      if (isObject(raw)) return this.#reuse(raw, path, depth);
      return ok({ value: raw, height: 0 });
    }
    if (raw === undefined) return refuse(path, "is undefined; use null, or leave it out");
    if (!isObject(raw)) return scalar(raw, path);
    return this.#raw(raw, path, depth);
  }

  /** A value the action assigned or created: validated and sealed, anything odd refused with its path. */
  #raw(raw: unknown, path: string, depth: number): PieceResult {
    const known = nodeFrom(raw);
    if (known) return this.#node(known, path, depth);
    if (!isObject(raw)) return scalar(raw, path);
    if (depth >= MAX_DEPTH) return refuse(path, `is nested more than ${MAX_DEPTH} levels deep`);
    if (this.#seen.has(raw)) return refuse(path, "refers back to itself (a circular reference)");
    return Array.isArray(raw) ? this.#rawArray(raw, path, depth) : this.#rawObject(raw, path, depth);
  }

  #rawArray(raw: unknown[], path: string, depth: number): PieceResult {
    if (Object.getPrototypeOf(raw) !== Array.prototype) return refuse(path, "is a subclass of Array");
    const length = raw.length;
    if (Reflect.ownKeys(raw).length !== length + 1) return refuse(path, "has holes or extra properties");
    this.#seen.add(raw);
    try {
      return this.#rawArrayItems(raw, length, path, depth);
    } finally {
      this.#seen.delete(raw);
    }
  }

  #rawArrayItems(raw: unknown[], length: number, path: string, depth: number): PieceResult {
    const out: unknown[] = new Array<unknown>(length);
    let height = 1;
    for (let index = 0; index < length; index++) {
      const childPath = `${path}[${index}]`;
      const item = rawProperty(raw, String(index), childPath);
      if (!item.ok) return item;
      const result = this.#raw(item.value, childPath, depth + 1);
      if (!result.ok) return result;
      out[index] = result.value.value;
      height = Math.max(height, 1 + result.value.height);
    }
    Object.freeze(out);
    rememberSealedHeight(out, height);
    return ok({ value: out, height });
  }

  #rawObject(raw: object, path: string, depth: number): PieceResult {
    const prototype: unknown = Object.getPrototypeOf(raw);
    if (prototype !== Object.prototype && prototype !== null) {
      const kind = kindOf(raw);
      return refuse(path, `is ${article(kind)} ${kind}`);
    }
    this.#seen.add(raw);
    try {
      return this.#rawObjectKeys(raw as Record<string, unknown>, path, depth);
    } finally {
      this.#seen.delete(raw);
    }
  }

  #rawObjectKeys(raw: Record<string, unknown>, path: string, depth: number): PieceResult {
    const out: Record<string, unknown> = {};
    let height = 1;
    for (const key of Reflect.ownKeys(raw)) {
      if (typeof key === "symbol") return refuse(path, "has symbol keys");
      if (key === "__proto__") return refuse(`${path}.${key}`, "is a reserved name");
      const childPath = `${path}.${key}`;
      const item = rawProperty(raw, key, childPath);
      if (!item.ok) return item;
      const result = this.#raw(item.value, childPath, depth + 1);
      if (!result.ok) return result;
      out[key] = result.value.value;
      height = Math.max(height, 1 + result.value.height);
    }
    Object.freeze(out);
    rememberSealedHeight(out, height);
    return ok({ value: out, height });
  }
}

/** A raw own property of an assigned object, or the reason it is not allowed. */
function rawProperty(source: object, key: string, path: string): Result<unknown, DataError> {
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (!descriptor) return refuse(path, Array.isArray(source) ? "is a hole" : "is missing");
  if (!("value" in descriptor)) return refuse(path, "is a getter or setter");
  if (!descriptor.enumerable && !Array.isArray(source)) return refuse(path, "is hidden (not enumerable)");
  if (descriptor.value === undefined) return refuse(path, "is undefined; use null, or leave it out");
  return ok(descriptor.value);
}

/** A scalar in an assigned value, checked and normalized as plain data. */
function scalar(value: unknown, path: string): PieceResult {
  if (value === null || typeof value === "string" || typeof value === "boolean") return ok({ value, height: 0 });
  if (typeof value !== "number") {
    if (value === undefined) return refuse(path, "is undefined; use null, or leave it out");
    return refuse(path, `is a ${typeof value}`);
  }
  if (!Number.isFinite(value)) return refuse(path, `is ${String(value)}; only finite numbers are allowed`);
  return ok({ value: Object.is(value, -0) ? 0 : value, height: 0 });
}

/** Whether the draft view has a symbol key set on it (sealed sources never have one). */
function hasOwnSymbol(node: DraftNode, view: object): boolean {
  if (node.changed.size === 0) return false;
  for (const key of node.changed) {
    if (typeof key === "symbol" && Object.prototype.hasOwnProperty.call(view, key)) return true;
  }
  return false;
}

function needsWork(node: DraftNode): boolean {
  if (node.copy !== undefined || node.changed.size > 0) return true;
  for (const child of node.nodes.values()) if (needsWork(child)) return true;
  return false;
}

function refuse(path: string, problem: string): Result<never, DataError> {
  return err({ code: "INVALID_DATA", message: `${path} ${problem}.`, path });
}

function refusal(refusal: DataRefusal, label: string): Result<never, DataError> {
  const path = refusal.path(label);
  return refuse(path, refusal.problem);
}

/** "Date", "Map"... for messages, without trusting a hostile prototype. */
function kindOf(value: object): string {
  try {
    const name: unknown = Object.getPrototypeOf(value)?.constructor?.name;
    return typeof name === "string" && name !== "" ? name : "class instance";
  } catch {
    return "class instance";
  }
}
