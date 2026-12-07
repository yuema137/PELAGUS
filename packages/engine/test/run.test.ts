import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ArtifactRecord } from "@pelagus/spec";
import { beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { ConfigError, runTeam, validate } from "../src/index.js";

const repo = resolve(import.meta.dirname, "../../..");
const example = join(repo, "examples/best-of-three");
const input = JSON.parse(readFileSync(join(example, "input.json"), "utf8"));

beforeAll(() => {
  // The example nodes import pelagus_sdk; use the copy in this repository.
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
});

/** Copies the example to a temporary directory and applies `edit` to its team manifest. */
function exampleCopy(edit: (team: Record<string, any>) => void = () => {}): string {
  const dir = mkdtempSync(join(tmpdir(), "pelagus-test-"));
  cpSync(example, dir, { recursive: true });
  const teamFile = join(dir, "team.yaml");
  const team = parse(readFileSync(teamFile, "utf8"));
  edit(team);
  writeFileSync(teamFile, stringify(team));
  return teamFile;
}

function artifacts(dir: string, ids: string[]): ArtifactRecord[] {
  return ids.map((id) => JSON.parse(readFileSync(join(dir, "artifacts", id, "record.json"), "utf8")));
}

function listArtifacts(runDir: string): string[] {
  return readdirSync(join(runDir, "artifacts")).sort();
}

function runsDir(): string {
  return mkdtempSync(join(tmpdir(), "pelagus-runs-"));
}

describe("best-of-three example", () => {
  it("drops the faulty run, keeps the most precise remaining one, and records every artifact", () => {
    const result = runTeam(join(example, "team.yaml"), input, { runsDir: runsDir() });
    expect(result.run.status).toBe("succeeded");

    const records = artifacts(result.dir, listArtifacts(result.dir));
    for (const r of records) expect(validate(ArtifactRecord, r).errors).toEqual([]);

    const simB = records.find((r) => r.producer.step === "best-of-three/sim-b" && r.role === "output")!;
    expect(simB.status).toBe("rejected");
    expect(simB.reasons.join()).toContain("uncertainty");

    const contract = records.find((r) => r.role === "contract")!;
    expect(contract.decision?.policy).toBe("best-by");
    expect(contract.decision?.chosen).toContain("sim-c-output");

    const simC = records.find((r) => r.id === contract.decision?.chosen)!;
    expect(simC.files).toEqual(["files/events.csv"]);
    expect(existsSync(join(result.dir, "artifacts", simC.id, "files/events.csv"))).toBe(true);

    expect(result.output?.data).toMatchObject({ seed: 3, resolution: 1 });
  });
});

describe("reject policies", () => {
  it("fail: stops the run and reports the rejected artifact", () => {
    const team = exampleCopy((t) => (t.onReject = { action: "fail" }));
    const result = runTeam(team, input, { runsDir: runsDir() });
    expect(result.run.status).toBe("failed");
    expect(result.run.error).toContain("sim-b: output rejected");
    expect(result.run.error).toContain("uncertainty");
  });

  it("retry: re-runs the step up to maxRetries times, then fails", () => {
    const team = exampleCopy((t) => (t.onReject = { action: "retry", maxRetries: 2 }));
    const result = runTeam(team, input, { runsDir: runsDir() });
    expect(result.run.status).toBe("failed");
    const attempts = artifacts(result.dir, listArtifacts(result.dir))
      .filter((r) => r.producer.step.endsWith("/sim-b") && r.role === "output")
      .map((r) => r.producer.attempt);
    expect(attempts).toEqual([1, 2, 3]);
  });
});

describe("contract compatibility layer", () => {
  it("rejects an output at the contract entry with a validator's reason, before the decision layer", () => {
    const team = exampleCopy((t) => {
      t.contracts["keep-most-precise"].validators = [
        {
          id: "max-resolution",
          command: [
            "python3",
            "-c",
            "import json,os,sys; r=json.load(open(os.environ['PELAGUS_ARTIFACT'])); " +
              "sys.exit('resolution too coarse') if r['data']['resolution'] >= 2 else None",
          ],
        },
      ];
    });
    const result = runTeam(team, input, { runsDir: runsDir() });
    expect(result.run.status).toBe("succeeded");
    const records = artifacts(result.dir, listArtifacts(result.dir));
    const rejected = records.filter((r) => r.role === "contract" && r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reasons).toEqual(["validator max-resolution: resolution too coarse"]);
    const decision = records.find((r) => r.role === "contract" && r.status === "accepted")!;
    expect(decision.parents).toHaveLength(1);
  });
});

describe("failures", () => {
  it("records a program that cannot start as an execution failure", () => {
    const team = exampleCopy();
    const nodeFile = join(team, "..", "nodes/simulate.yaml");
    const node = parse(readFileSync(nodeFile, "utf8"));
    node.command = ["definitely-not-a-program"];
    writeFileSync(nodeFile, stringify(node));
    const result = runTeam(team, input, { runsDir: runsDir() });
    expect(result.run.status).toBe("failed");
    expect(result.run.error).toContain("simulate failed");
  });

  it("rejects a workflow that calls an unknown node before anything runs", () => {
    const team = exampleCopy((t) => (t.workflow.steps[0].call = "missing"));
    expect(() => runTeam(team, input, { runsDir: runsDir() })).toThrow(ConfigError);
  });

  it("rejects input that does not match the team's input schema", () => {
    const result = runTeam(join(example, "team.yaml"), { samples: 1 }, { runsDir: runsDir() });
    expect(result.run.status).toBe("failed");
    expect(result.run.error).toContain("input does not match");
  });
});

