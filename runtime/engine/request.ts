/**
 * Reading a request before it joins the queue.
 *
 * `send(event, payload, options)` comes from outside code, so nothing in it is
 * trusted. It is checked once, here, and turned into a Request the machine can rely
 * on: an event this machine knows, a frozen copy of the payload, and a valid key.
 *
 *   not an event, or one this machine has no rule for   UNKNOWN_EVENT
 *   payload that is not plain data                      INVALID_DATA, naming the place
 *   options that are not an object, a bad key           INVALID_REQUEST
 *   anything that throws while being read               INVALID_REQUEST
 */
import { sealData } from "../../core/data/plain.js";
import { type FsmError, fsmError, ok, type Result } from "../../core/result.js";
import { inWords } from "../../core/support/in-words.js";
import { isInstance, isObject } from "../../core/support/shape.js";
import { Event } from "../../model/events/event.js";

/** A request that has been checked: safe to queue and to run. */
export interface Request {
  readonly event: Event<unknown>;
  /** A frozen copy of the payload. */
  readonly payload: unknown;
  readonly key: string | undefined;
}

/** Checks `send(event, ...rest)` for the machine `machineName`, which knows `events`. */
export function readRequest(
  machineName: string,
  events: ReadonlySet<Event<unknown>>,
  trigger: unknown,
  rest: readonly unknown[],
): Result<Request, FsmError> {
  try {
    if (!isInstance(trigger, Event) || !events.has(trigger)) {
      return fsmError("UNKNOWN_EVENT", `"${machineName}" has no rule for event "${eventNameOf(trigger)}".`, {
        machine: machineName,
      });
    }
    const key = readKey(rest[1], machineName);
    if (!key.ok) return key;
    const payload = sealData(rest[0], "payload");
    if (!payload.ok) {
      return fsmError("INVALID_DATA", payload.error.message, { machine: machineName, event: trigger.name });
    }
    return ok({ event: trigger, payload: payload.value, key: key.value });
  } catch (thrown) {
    return fsmError("INVALID_REQUEST", `The request could not be read: ${inWords(thrown)}`, {
      machine: machineName,
    });
  }
}

/** A readable name for whatever was passed as the event. */
function eventNameOf(trigger: unknown): string {
  if (isInstance(trigger, Event)) return trigger.name;
  return inWords(trigger);
}

/** The key from the send options: absent, or a non-empty string. */
function readKey(options: unknown, machineName: string): Result<string | undefined, FsmError> {
  if (options === undefined || options === null) return ok(undefined);
  if (!isObject(options)) return invalidRequest("Send options must be an object.", machineName);
  const key: unknown = (options as { key?: unknown }).key;
  if (key === undefined) return ok(undefined);
  if (typeof key !== "string" || key.trim() === "") {
    return invalidRequest("A key must be a non-empty string.", machineName);
  }
  return ok(key);
}

function invalidRequest(message: string, machineName: string): Result<never, FsmError> {
  return fsmError("INVALID_REQUEST", message, { machine: machineName });
}
