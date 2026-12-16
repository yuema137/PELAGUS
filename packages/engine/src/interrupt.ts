/**
 * Stopping a run on SIGINT or SIGTERM. Node programs run in their own process
 * groups (so a timeout can stop each as a whole), which also means a signal to
 * the engine does not reach them; the handler stops them itself.
 */

const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;
type Interrupt = keyof typeof EXIT_CODES;

/**
 * Runs `body` with handlers for SIGINT and SIGTERM installed. On a signal,
 * `onInterrupt` runs (it must be synchronous) and the process exits with
 * 130 or 143. The handlers are removed when `body` ends.
 */
export async function exitOnInterrupt<T>(onInterrupt: (signal: Interrupt) => void, body: () => Promise<T>): Promise<T> {
  const handlers = (Object.keys(EXIT_CODES) as Interrupt[]).map((signal) => {
    const handler = () => {
      onInterrupt(signal);
      process.exit(EXIT_CODES[signal]);
    };
    process.once(signal, handler);
    return () => process.off(signal, handler);
  });
  try {
    return await body();
  } finally {
    for (const remove of handlers) remove();
  }
}
