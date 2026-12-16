/**
 * Whether an invocation gets another attempt, decided from its recorded
 * attempts alone, so the engine and the run model decide the same way.
 *
 * A failure that counts uses one of the instance's `attempts`. One that does
 * not count (predicted before any cost) uses none, but at most `attempts` of
 * them are retried, so a node cannot make the engine retry forever. An
 * interruption (class `interrupted`) is the engine's own and uses nothing at
 * all. A failure that is not retryable, a success and a refusal end the
 * invocation.
 */
import type { Failure, InvocationState } from "@pelagus/spec";

export interface EndedAttempt {
  state: InvocationState;
  failure?: Failure;
}

export type Next = { done: true } | { done: false; attempt: number };

export const INTERRUPTED = "interrupted";

export function nextAttempt(history: EndedAttempt[], attempts: number): Next {
  const last = history.at(-1);
  if (last === undefined) return { done: false, attempt: 1 };
  if (last.state !== "failed" || !last.failure?.retryable) return { done: true };
  const failures = history.flatMap((h) => (h.failure && h.failure.class !== INTERRUPTED ? [h.failure] : []));
  const counted = failures.filter((f) => f.counts_as_attempt).length;
  const uncounted = failures.length - counted;
  if (counted >= attempts || uncounted > attempts) return { done: true };
  return { done: false, attempt: history.length + 1 };
}
