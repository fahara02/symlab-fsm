/**
 * The longest a clock can wait: `setTimeout` treats anything longer as 1 ms.
 */

/** The longest delay, in milliseconds, that `setTimeout` waits for: about 24.8 days. */
export const MAX_DELAY_MS = 2_147_483_647; // constant: the platform's setTimeout ceiling (2^31 - 1 ms)
