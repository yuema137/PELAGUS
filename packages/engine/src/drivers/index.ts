/** The registered driver adapters. A new driver kind is one more entry here. */
import type { DriverAdapter } from "./adapter.js";
import { programDriver } from "./program.js";
import { teamDriver } from "./team.js";

const adapters: Record<string, DriverAdapter> = {
  [programDriver.kind]: programDriver,
  [teamDriver.kind]: teamDriver,
};

export function adapterFor(kind: string): DriverAdapter {
  const adapter = adapters[kind];
  // The loader refuses unknown kinds, so reaching this is an engine defect, not a user error.
  if (!adapter) throw new Error(`no adapter is registered for driver kind '${kind}'`);
  return adapter;
}
