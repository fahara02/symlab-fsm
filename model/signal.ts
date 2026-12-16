/**
 * The abort signal an action is given, typed without depending on a host's DOM or Node
 * types. It is structurally the standard AbortSignal: the runtime hands out a real one
 * when the host has AbortController.
 */

/** An action's abort signal: aborted when the action times out (HANDLER_TIMEOUT). */
export interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  onabort: ((event: unknown) => unknown) | null;
  addEventListener(type: string, listener: unknown, options?: unknown): void;
  removeEventListener(type: string, listener: unknown, options?: unknown): void;
  dispatchEvent(event: unknown): boolean;
  throwIfAborted(): void;
}
