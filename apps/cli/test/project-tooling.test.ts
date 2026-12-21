import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getExpectedPassphrase } from "@reseed-labs/stellar";
import { runCli, type CliRpcClient } from "../src/cli.js";
import { checkRuntime } from "../src/project-tooling.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function invoke(args: string[], rpc?: CliRpcClient) {
  const lines: string[] = [];
  const exit = await runCli([...args, "--json"], { stdout: (s) => lines.push(s), stderr: (s) => lines.push(s) }, {
    env: { RESEED_TEST_SEED: "reseed-tooling-test-only-seed" },
    createRpcClient: () => { if (!rpc) throw new Error("Unexpected RPC"); return rpc; },
  });
  return { exit, payload: JSON.parse(lines.join("\n")) as Record<string, unknown> };
}

async function project() {
  const parent = await mkdtemp(join(tmpdir(), "reseed-tooling-"));
  directories.push(parent);
  return join(parent, "project");
}

describe("project tooling", () => {
  it("initializes a usable project without overwriting existing files", async () => {
    const dir = await project();
    expect((await invoke(["init", dir, "--network", "quickstart"])).exit).toBe(0);
    const path = join(dir, "reseed.json");
    const original = await readFile(path, "utf8");
    expect((await invoke(["init", dir, "--network", "quickstart"])).exit).toBe(4);
    expect(await readFile(path, "utf8")).toBe(original);
    expect((await invoke(["validate", path, "--profile", "default"])).exit).toBe(0);
    const exported = await invoke(["export", path, "--profile", "default"]);
    expect(exported.exit).toBe(0);
    expect(exported.payload["manifest"]).toMatchObject({ network: "quickstart", seed: { mode: "env" } });
    expect(JSON.stringify(exported)).not.toContain("reseed-tooling-test-only-seed");
    expect((await invoke(["init", join(dir, "bad"), "--network", "mainnet"])).exit).toBe(2);
  });

  it("compares profiles and rejects incompatible comparison modes", async () => {
    const dir = await project();
    await invoke(["init", dir, "--network", "quickstart"]);
    const path = join(dir, "reseed.json");
    const document = JSON.parse(await readFile(path, "utf8")) as { profiles: Record<string, unknown> };
    document.profiles["other"] = { extends: "default" };
    await writeFile(path, JSON.stringify(document));
    const diff = await invoke(["diff", path, "--profile", "default", "--compare-profile", "other"]);
    expect(diff.exit).toBe(0);
    expect(diff.payload["comparison"]).toMatchObject({ added: [], removed: [], changed: [] });
    const invalidPlan = await invoke(["plan", path, "--profile", "default", "--compare-profile", "other"]);
    expect(invalidPlan.exit).toBe(2);
    expect(invalidPlan.payload).toMatchObject({ ok: false, exitCode: 2, error: { code: "UNSUPPORTED_FLAG_FOR_COMMAND" } });
    expect(invalidPlan.payload).not.toHaveProperty("command");
    expect((await invoke(["diff", path, "--profile", "default"])).exit).toBe(2);
    expect((await invoke(["diff", path, "--compare", path, "--compare-profile", "other"])).exit).toBe(2);
  });

  it("checks runtime and RPC identity without submitting", async () => {
    expect(checkRuntime("22.11.0")).toBe(false);
    expect(checkRuntime("22.12.0")).toBe(true);
    expect((await invoke(["doctor"])).exit).toBe(0);
    expect((await invoke(["doctor", "--rpc-url", "http://localhost:8000"])).exit).toBe(2);
    const send = vi.fn();
    const rpc = { getNetwork: () => Promise.resolve({ passphrase: getExpectedPassphrase("testnet") }),
      sendSignedTransaction: send } as unknown as CliRpcClient;
    expect((await invoke(["doctor", "--network", "testnet", "--rpc-url", "http://localhost:8000"], rpc)).exit).toBe(0);
    expect((await invoke(["doctor", "--network", "quickstart", "--rpc-url", "http://localhost:8000"], rpc)).exit).toBe(4);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports live status without submitting or writing a checkpoint", async () => {
    const dir = await project();
    await invoke(["init", dir, "--network", "quickstart"]);
    const send = vi.fn();
    const rpc = {
      getNetwork: () => Promise.resolve({ network: "quickstart", passphrase: getExpectedPassphrase("quickstart"), protocolVersion: "23" }),
      getAccountEntry: () => Promise.resolve(null),
      getLatestLedger: () => Promise.resolve({ id: "a".repeat(64), sequence: 10, closeTime: "100", protocolVersion: 23 }),
      getHealth: () => Promise.resolve({ status: "healthy", oldestLedger: 1, latestLedger: 10, ledgerRetentionWindow: 100 }),
      sendSignedTransaction: send,
    } as unknown as CliRpcClient;
    const status = await invoke(["status", join(dir, "reseed.json"), "--profile", "default"], rpc);
    expect(status.exit).toBe(5);
    expect(status.payload).toMatchObject({ command: "status", signed: false, submitted: false });
    expect((await invoke(["status", join(dir, "reseed.json"), "--write-checkpoint", join(dir, "checkpoint")])).exit).toBe(2);
    expect(send).not.toHaveBeenCalled();
  });
});
