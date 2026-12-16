/** Default host timer adapter; works in Node and browsers without leaking either handle type. */
import { fault, success } from "../result.js";
import type { Scheduler } from "./contracts.js";
export const hostScheduler: Scheduler = {
  schedule(delayMs, fire) {
    try {
      const timer = globalThis.setTimeout(fire, delayMs);
      return success(() => {
        try {
          globalThis.clearTimeout(timer);
          return success(undefined);
        } catch {
          return fault("SCHEDULER_FAILED");
        }
      });
    } catch {
      return fault("SCHEDULER_FAILED");
    }
  },
};
