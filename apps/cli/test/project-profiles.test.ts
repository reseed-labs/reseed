import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_EXIT_CODES, runCli } from "../src/index.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function capture() {
  const output: string[] = [];
  return { output, io: { stdout: (line: string) => output.push(line), stderr: (line: string) => output.push(line) } };
}

describe("CLI project profiles", () => {
  const example = resolve(import.meta.dirname, "../../../examples/projects/basic/reseed.json");
  const noRpc = vi.fn((): never => { throw new Error("Unexpected RPC"); });

  it("resolves and plans both profiles offline with explicit networks", async () => {
    for (const [profile, network, code] of [["local", "quickstart", "USD"], ["test", "testnet", "TEST"]]) {
      const result = capture();
      expect(await runCli(["resolve", example, "--profile", profile ?? "", "--json"], result.io, {
        createRpcClient: noRpc, env: {},
      })).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(JSON.parse(result.output.join(""))).toMatchObject({
        profile, network, manifest: { network, assets: [{ alias: "usd", code, issuer: "issuer" }] },
      });
      const plan = capture();
      expect(await runCli(["plan", example, "--profile", profile ?? "", "--json"], plan.io, {
        createRpcClient: noRpc, env: {},
      })).toBe(CLI_EXIT_CODES.SUCCESS);
    }
    expect(noRpc).not.toHaveBeenCalled();
  });

  it("requires explicit profile selection and rejects profile flags on plain manifests", async () => {
    const missing = capture();
    expect(await runCli(["resolve", example, "--json"], missing.io)).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(missing.output.join("")).toContain("PROJECT_PROFILE_REQUIRED");
    const plain = capture();
    expect(await runCli(["validate", resolve(import.meta.dirname, "../../../examples/manifests/valid-minimal.json"),
      "--profile", "local", "--json"], plain.io)).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
  });

  it("produces the same plan as the resolved standalone manifest", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-project-plan-"));
    dirs.push(dir);
    const resolved = capture();
    expect(await runCli(["resolve", example, "--profile", "local", "--json"], resolved.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    const payload = JSON.parse(resolved.output.join("")) as { manifest: unknown };
    const standalone = join(dir, "manifest.json");
    await writeFile(standalone, JSON.stringify(payload.manifest));
    const fromProject = capture();
    const fromManifest = capture();
    expect(await runCli(["plan", example, "--profile", "local", "--json"], fromProject.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(await runCli(["plan", standalone, "--json"], fromManifest.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(fromProject.output.join(""))).toEqual(JSON.parse(fromManifest.output.join("")));
  });

  it("rejects malformed or secret-bearing project documents without echoing them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-project-test-"));
    dirs.push(dir);
    const project = join(dir, "reseed.json");
    const secret = "S" + "A".repeat(55);
    await writeFile(project, JSON.stringify({
      kind: "reseed-project", version: 1, base: "base.json", profiles: { local: { network: "quickstart" } },
    }));
    for (const contents of [JSON.stringify({ seed: { mode: "inlineTestSeed", value: secret } }), `{"broken":"${secret}`]) {
      await writeFile(join(dir, "base.json"), contents);
      const result = capture();
      expect(await runCli(["resolve", project, "--profile", "local", "--json"], result.io)).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
      expect(result.output.join("")).not.toContain(secret);
    }
  });

  it.skipIf(process.platform === "win32")("rejects symlink escapes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-project-root-"));
    const outside = await mkdtemp(join(tmpdir(), "reseed-project-outside-"));
    dirs.push(dir, outside);
    await writeFile(join(outside, "base.json"), JSON.stringify({ version: 1 }));
    await symlink(join(outside, "base.json"), join(dir, "base.json"));
    await writeFile(join(dir, "reseed.json"), JSON.stringify({
      kind: "reseed-project", version: 1, base: "base.json", profiles: { local: { network: "quickstart" } },
    }));
    const result = capture();
    expect(await runCli(["resolve", join(dir, "reseed.json"), "--profile", "local", "--json"], result.io))
      .toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(result.output.join("")).toContain("PROJECT_PATH_INVALID");
  });
});
