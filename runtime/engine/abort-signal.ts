/**
 * Making an action's abort signal without depending on host types. Node 22 and every
 * browser have AbortController; a host without it still gets a small working signal.
 */
import type { AbortSignal } from "../../model/signal.js";

/** A signal and the one way the engine ends it. */
export interface SignalControl {
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}

/** A controller from the host, or undefined when it has none. */
interface AbortControllerLike {
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}

interface AbortHost {
  readonly AbortController?: new () => AbortControllerLike;
}

/** A fresh, not-yet-aborted signal. */
export function createSignal(): SignalControl {
  const host = globalThis as unknown as AbortHost;
  try {
    if (typeof host.AbortController === "function") return hostSignal(new host.AbortController());
  } catch {
    // Fall through to the small signal below.
  }
  return fallbackSignal();
}

/** A signal backed by the host's AbortController. */
function hostSignal(controller: AbortControllerLike): SignalControl {
  return {
    signal: controller.signal,
    abort: (reason) => {
      try {
        controller.abort(reason);
      } catch {
        // A host controller that fails to abort still must not break a step.
      }
    },
  };
}

/** The state of the small signal used when a host has no AbortController. */
interface Fallback {
  aborted: boolean;
  reason: unknown;
  onabort: ((event: unknown) => unknown) | null;
  readonly listeners: Set<unknown>;
}

/** A minimal signal for hosts without AbortController. */
function fallbackSignal(): SignalControl {
  const state: Fallback = { aborted: false, reason: undefined, onabort: null, listeners: new Set() };
  const signal = fallbackFace(state);
  return { signal, abort: (reason) => abortFallback(state, signal, reason) };
}

function fallbackFace(state: Fallback): AbortSignal {
  const signal: AbortSignal = {
    get aborted() {
      return state.aborted;
    },
    get reason() {
      return state.reason;
    },
    get onabort() {
      return state.onabort;
    },
    set onabort(handler) {
      state.onabort = handler;
    },
    addEventListener(type, listener) {
      if (type === "abort") state.listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "abort") state.listeners.delete(listener);
    },
    dispatchEvent(event) {
      callAbortListener(state.onabort, event);
      return true;
    },
    throwIfAborted() {
      if (state.aborted) throw state.reason ?? new Error("The operation was aborted.");
    },
  };
  return signal;
}

function abortFallback(state: Fallback, signal: AbortSignal, reason: unknown): void {
  if (state.aborted) return;
  state.aborted = true;
  state.reason = reason ?? new Error("The operation was aborted.");
  const event = { type: "abort", target: signal };
  for (const listener of [...state.listeners]) callAbortListener(listener, event);
  signal.dispatchEvent(event);
}

function callAbortListener(listener: unknown, event: unknown): void {
  try {
    if (typeof listener === "function") (listener as (event: unknown) => void)(event);
    else if (typeof listener === "object" && listener !== null && "handleEvent" in listener) {
      const handler = (listener as { handleEvent?: unknown }).handleEvent;
      if (typeof handler === "function") handler.call(listener, event);
    }
  } catch {
    // A listener on the signal must not stop the abort.
  }
}
