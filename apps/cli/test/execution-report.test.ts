import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "reseed-report-"));
  dirs.push(dir);
  const manifest = join(dir, "manifest.json");
  await writeFile(manifest, "{ invalid");
  return { dir, manifest, report: join(dir, "report.json") };
}

describe("execution report output", () => {
  it("writes a report for a failed run and includes the same report in JSON", async () => {
    const { manifest, report } = await fixture();
    const out: string[] = [];
    const exit = await runCli(["apply", manifest, "--report", report, "--json"], {
      stdout: (line) => { out.push(line); }, stderr: (line) => { out.push(line); },
    });
    const saved = JSON.parse(await readFile(report, "utf8")) as Record<string, unknown>;
    const output = JSON.parse(out.join("\n")) as { executionReport: unknown };
    expect(exit).toBe(3);
    expect(saved).toMatchObject({ version: 1, command: "apply", exitCode: 3, steps: [] });
    expect(output.executionReport).toEqual(saved);
  });

  it("refuses existing or conflicting output before attempting RPC", async () => {
    const { dir, manifest, report } = await fixture();
    await writeFile(report, "keep");
    const rpc = vi.fn();
    const io = { stdout: () => {}, stderr: () => {} };
    const deps = { createRpcClient: rpc };
    expect(await runCli(["apply", manifest, "--report", report], io, deps)).toBe(4);
    expect(await readFile(report, "utf8")).toBe("keep");
    const evidence = join(dir, "evidence.json");
    expect(await runCli(["apply", manifest, "--report", evidence, "--evidence-store", evidence], io, deps)).toBe(4);
    await expect(access(evidence)).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
    expect(await runCli(["plan", manifest, "--report", report], io, deps)).toBe(2);
  });
});
