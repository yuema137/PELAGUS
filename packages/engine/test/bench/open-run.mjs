// What one command costs on a long run driven from outside.
//
//   npm run build && node packages/engine/test/bench/open-run.mjs [rounds]
//
// Writes a synthetic open run of the example: one real round (the opening,
// hand-out, the three simulations, keep-most-precise, summarize: 12 lines),
// then the round's ten entries copied as rounds 2, 3, ... with their paths
// numbered (`sim-a@2`), chained, and every digest and firing id a copy cites
// made to follow it. With the default 1000 rounds the journal has 10,002
// lines. Then `pelagus status` and `pelagus fire hand-out` are timed, five
// times each (fire on a fresh copy each time), on the long run and on the
// one-round run, and the medians printed. Everything is written under a new
// temporary directory, removed at the end.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "../../../..");
const dist = join(repo, "packages/engine/dist");
const { openOutside, invokeIn, fireIn } = await import(join(dist, "index.js"));
const { firingId } = await import(join(dist, "firing/fire.js"));
const { idempotencyKey } = await import(join(dist, "invoke.js"));
const { canonicalJson, digestOfBytes } = await import(join(dist, "digest.js"));

const rounds = Number(process.argv[2] ?? 1000);
const REPS = 5;
const actor = { kind: "person", name: "Ada" };
const scratch = mkdtempSync(join(tmpdir(), "pelagus-bench-"));
process.env.PYTHONPATH = join(repo, "packages/sdk-python/src"); // the example's programs import the node-side SDK

/** One real round of the example, driven from outside; its run directory (12 journal lines). */
async function oneRound() {
  const as = { actor };
  const { run } = await openOutside(join(repo, "examples/best-of-three/team.yaml"), { runsDir: join(scratch, "runs"), ...as });
  await fireIn(run, "hand-out", { ...as, input: { samples: 400, truth: 5.0 } });
  for (const sim of ["sim-a", "sim-b", "sim-c"]) await invokeIn(run, sim, as);
  await fireIn(run, "keep-most-precise", as);
  await invokeIn(run, "summarize", as);
  return run;
}

/** `run`'s journal with its last ten entries (one round) copied as rounds 2..`rounds`. */
function lengthened(run, into) {
  cpSync(run, into, { recursive: true });
  const lines = readFileSync(join(run, "journal.jsonl"), "utf8").trim().split("\n");
  const entries = lines.map((l) => JSON.parse(l));
  const round = entries.slice(2);
  const out = [...lines];
  let prev = digestOfBytes(lines.at(-1));
  let work = round.filter((e) => e.work).length;
  for (let k = 2; k <= rounds; k++) {
    const renamed = new Map();
    for (const [n, original] of round.entries()) {
      const entry = followed(original, renamed);
      entry.prev = prev;
      entry.seq = out.length + 1;
      if (entry.path) entry.path = `${entry.path}@${k}`;
      if (entry.work) entry.work = `work/${String(++work).padStart(4, "0")}-${entry.path.replaceAll("/", ".").replace("@", ".")}-1`;
      if (entry.kind === "firing") {
        const id = firingId(entries[0].run, entry.path, entry.hyperedge, entry.items);
        renamed.set(original.id, id);
        entry.id = id;
      }
      if (entry.kind === "invocation_started") entry.idempotency_key = idempotencyKey(entry.firing, entry.path, entry.node);
      const text = canonicalJson(entry);
      prev = digestOfBytes(text);
      renamed.set(digestOfBytes(lines[n + 2]), prev);
      out.push(text);
    }
  }
  writeFileSync(join(into, "journal.jsonl"), `${out.join("\n")}\n`);
  return out.length;
}

/** A copy of a JSON value with every string `renamed` maps replaced. */
function followed(value, renamed) {
  if (typeof value === "string") return renamed.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => followed(v, renamed));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, followed(v, renamed)]));
}

const cli = join(dist, "cli.js");
const env = { ...process.env, PELAGUS_ACTOR: JSON.stringify(actor) };
writeFileSync(join(scratch, "study.json"), JSON.stringify({ samples: 400, truth: 5.0 }));

/** Seconds of one command, which must exit 0. */
function timed(args) {
  const start = process.hrtime.bigint();
  const ran = spawnSync("node", [cli, ...args], { cwd: scratch, env, encoding: "utf8" });
  const seconds = Number(process.hrtime.bigint() - start) / 1e9;
  if (ran.status !== 0) throw new Error(`pelagus ${args.join(" ")} exited ${ran.status}: ${ran.stderr}`);
  return seconds;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function measure(run, name) {
  const status = Array.from({ length: REPS }, () => timed(["status", run]));
  const fire = Array.from({ length: REPS }, (_, i) => {
    const copy = join(scratch, `fire-${name}-${i}`);
    cpSync(run, copy, { recursive: true });
    return timed(["fire", copy, "hand-out", "--input", "study.json"]);
  });
  const lines = readFileSync(join(run, "journal.jsonl"), "utf8").trim().split("\n").length;
  console.log(`${name} (${lines} lines): status median ${median(status).toFixed(3)} s [${status.map((s) => s.toFixed(3)).join(", ")}]; fire median ${median(fire).toFixed(3)} s [${fire.map((s) => s.toFixed(3)).join(", ")}]`);
}

try {
  const short = await oneRound();
  const long = join(scratch, "long");
  lengthened(short, long);
  const verified = spawnSync("node", [cli, "verify", long], { encoding: "utf8" });
  console.log(`verify of the long run: exit ${verified.status}; ${verified.stdout.trim().split("\n").slice(0, 3).join(" | ")}`);
  measure(short, "one round");
  measure(long, `${rounds} rounds`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
