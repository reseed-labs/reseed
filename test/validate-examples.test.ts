import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT_PATH = resolve(ROOT, "scripts/validate-examples.mjs");

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

interface ScriptRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runScript(root: string): Promise<ScriptRun> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT_PATH, root]);
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: unknown; stderr?: unknown };
    return {
      code: typeof failed.code === "number" ? failed.code : 1,
      stdout: typeof failed.stdout === "string" ? failed.stdout : "",
      stderr: typeof failed.stderr === "string" ? failed.stderr : "",
    };
  }
}

describe("validate:examples automation", () => {
  it("passes on the real repository examples via the built CLI", async () => {
    const run = await runScript(ROOT);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("validate:examples passed");
    expect(run.stdout).toContain("examples/manifests/valid-minimal.json");
    expect(run.stdout).toContain("examples/manifests/valid-full.json");
    expect(run.stdout).toContain("examples/manifests/valid-offers.json");
    expect(run.stdout).toContain("examples/manifests/invalid-network.json");
    expect(run.stdout).toContain("examples/manifests/invalid-account-reference.json");
    expect(run.stdout).toContain("examples/recipes/asset-and-sac.manifest.json");
    // Spawns the built CLI over every example; Windows CI exceeded the
    // default 5s test timeout at ~5.02s (observed in PR #163 CI).
  }, 30_000);

  it("fails with build instructions when the built CLI is missing", async () => {
    const emptyRoot = await mkdtemp(join(tmpdir(), "reseed-validate-examples-"));
    tempDirs.push(emptyRoot);

    const run = await runScript(emptyRoot);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("Built CLI not found");
    expect(run.stderr).toContain("npm run build");
  });
});
