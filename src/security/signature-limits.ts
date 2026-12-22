/** Throws unless `value` is a whole number of at least 1, naming the knob and why a lower floor is refused. @internal */
export function assertWholeAtLeastOne(operation: string, knob: string, value: number, unit: string, why: string): void {
  if (!Number.isInteger(value)) throw new Error(`${operation}: ${knob} is ${value}, which is not a whole number.`);
  if (value < 1) throw new Error(`${operation}: ${knob} is ${value}, below the 1-${unit} floor — ${why}.`);
}

/** The clock `now` reads, or `Date.now`, in whole epoch seconds. @internal */
export function readEpochSeconds(now: (() => number) | undefined): number {
  return Math.floor((now?.() ?? Date.now()) / 1000);
}
