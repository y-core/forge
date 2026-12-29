import type { LoadingTest } from "./types";

// A test further off drives the code through a whole command, so it is slow and rarely the one that notices.
const NEAR_DISTANCE = 3;

/** The tests that load each file, nearest first: its co-located test, then by import distance, then in the order of `tests`. @internal */
export function findNearestTests(tests: readonly string[], edges: (file: string) => readonly string[]): (file: string) => LoadingTest[] {
  const reached = new Map<string, LoadingTest[]>();
  for (const test of tests) {
    const seen = new Set([test]);
    let ring = [test];
    for (let distance = 0; ring.length > 0; distance++) {
      for (const file of ring) reached.set(file, [...(reached.get(file) ?? []), { test, distance }]);
      ring = [...new Set(ring.flatMap((file) => [...edges(file)]))].filter((file) => !seen.has(file));
      for (const file of ring) seen.add(file);
    }
  }
  return (file) => {
    const own = file.replace(/\.tsx?$/, ".test.");
    const rank = (test: string): number => (test.startsWith(own) ? 0 : 1);
    return [...(reached.get(file) ?? [])].sort((a, b) => rank(a.test) - rank(b.test) || a.distance - b.distance);
  };
}

/** The tests an alteration is run against: at most `maxTests`, and none past the near distance unless every one is. @internal */
export function selectTests(loading: readonly LoadingTest[], maxTests: number): string[] {
  const reach = Math.max(NEAR_DISTANCE, Math.min(...loading.map(({ distance }) => distance)));
  return loading
    .filter(({ distance }) => distance <= reach)
    .slice(0, maxTests)
    .map(({ test }) => test);
}
