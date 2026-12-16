/**
 * The one shared empty list: frozen, so it can be handed out without a copy.
 */

/** An empty, frozen list, for "nothing here" answers that allocate nothing. */
export const EMPTY: readonly never[] = Object.freeze([]);
