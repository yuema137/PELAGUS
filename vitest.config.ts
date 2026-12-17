import { defineConfig } from "vitest/config";

// Engine tests run real processes and sync every journal entry and stored
// object to disk (the engine's durability rule). On a host whose disk is busy
// with other work a sync can wait seconds, so the default five-second test
// timeout is too tight; a test that hangs still fails.
export default defineConfig({ test: { testTimeout: 30_000 } });
