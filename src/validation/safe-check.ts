import { v } from "./validation";

// Keyed by the predicate, which valibot puts on a `check` issue; one predicate can be vouched with
// several messages, so an issue's own message is surfaced only when its predicate vouched for it.
// warden-allow code-rules-module-state — keyed by the predicate a schema vouches for, never by a request
const vouchedMessages = new WeakMap<object, Set<string>>();

/** A `v.check` whose message states the requirement and never the value. @public */
export function createVouchedCheck<TInput>(requirement: (input: TInput) => boolean, message: string): v.CheckAction<TInput, string> {
  const messages = vouchedMessages.get(requirement) ?? new Set<string>();
  messages.add(message);
  vouchedMessages.set(requirement, messages);
  return v.check(requirement, message);
}

/** The vouched message behind one issue, or `undefined` — an unvouched message is never surfaced. @internal */
export function vouchedMessage(issue: v.BaseIssue<unknown>): string | undefined {
  const requirement = (issue as { requirement?: unknown }).requirement;
  if (typeof requirement !== "function") return undefined;
  return vouchedMessages.get(requirement)?.has(issue.message) === true ? issue.message : undefined;
}
