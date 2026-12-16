/**
 * Reachability, checked on a machine's description rather than when it is built: a
 * half-written machine should still run.
 *
 *   const unreachable = checkReachable(worker.describe());
 *   assert.deepEqual(unreachable, []);   // or the names of states nothing leads to
 */
import type { Description, TransitionDescription } from "./description.js";

/** Names of the states in `description` that cannot be reached from its initial state, in order. */
export function checkReachable(description: Description): readonly string[] {
  const reached = reachedFrom(description.initial, edgesOf(description.transitions));
  return Object.freeze(description.states.map((state) => state.name).filter((name) => !reached.has(name)));
}

/** From each state name, the target states of its rules. */
function edgesOf(transitions: readonly TransitionDescription[]): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  for (const transition of transitions) {
    if (transition.to === null) continue;
    for (const source of transition.from) addEdge(edges, source, transition.to);
  }
  return edges;
}

function addEdge(edges: Map<string, Set<string>>, source: string, target: string): void {
  const targets = edges.get(source) ?? new Set<string>();
  edges.set(source, targets);
  targets.add(target);
}

/** Every state name reachable from `initial` by following edges. */
function reachedFrom(initial: string, edges: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const reached = new Set<string>([initial]);
  const queue = [initial];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const next of edges.get(current) ?? []) {
      if (reached.has(next)) continue;
      reached.add(next);
      queue.push(next);
    }
  }
  return reached;
}
