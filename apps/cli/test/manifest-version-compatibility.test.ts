import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_EXIT_CODES, runCli } from "../src/index.js";

// Synthetic format-valid Ed25519 public key (StrKey dummy, never funded).
const DUMMY_PUBLIC_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-version-compat-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function captureIo() {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  return {
    stdoutLines,
    stderrLines,
    io: {
      stdout: (line: string) => stdoutLines.push(line),
      stderr: (line: string) => stderrLines.push(line),
    },
  };
}

async function writeVersionManifest(dir: string, version: unknown): Promise<string> {
  const manifestPath = join(dir, `manifest-v${String(version)}.json`);
  await writeFile(
    manifestPath,
    JSON.stringify({
      version,
      network: "testnet",
      accounts: [{ alias: "admin", source: "external", publicKey: DUMMY_PUBLIC_KEY }],
    }),
  );
  return manifestPath;
}

describe("CLI manifest version compatibility", () => {
  it("validates offers but never provisions part of an unsupported plan", async () => {
    const fixture = resolve(import.meta.dirname, "../../../examples/manifests/valid-offers.json");
    const unexpected = vi.fn((): never => {
      throw new Error("Unexpected side effect");
    });
    const deps = {
      env: {}, createRpcClient: unexpected, createFriendbotClient: unexpected,
      createEvidenceStore: unexpected,
    };
    const validate = captureIo();
    expect(await runCli(["validate", fixture, "--json"], validate.io, deps)).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(validate.stdoutLines.join(""))).toMatchObject({ version: 2, summary: { offers: 1 } });
    const human = captureIo();
    expect(await runCli(["validate", fixture], human.io, deps)).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(human.stdoutLines.join("\n")).toContain("Validated 1 offer. Planning and execution are unavailable");
    for (const args of [
      ["plan"], ["plan", "--checkpoint", "missing.json"], ["verify"], ["apply"],
      ["apply", "--dry-run"], ["apply", "--allow-payments"], ["seed"],
    ]) {
      const output = captureIo();
      expect(await runCli([...args, fixture, "--json"], output.io, deps)).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
      const payload = JSON.parse(output.stdoutLines.join("")) as { diagnostics: unknown[] };
      expect(payload.diagnostics).toContainEqual(
        expect.objectContaining({ phase: "planner", code: "PLAN_UNSUPPORTED_RESOURCE", path: "offers" }),
      );
      expect(payload).not.toHaveProperty("plan");
    }
    expect(unexpected).not.toHaveBeenCalled();
  });

  it("exits 3 with UNSUPPORTED_VERSION for future versions under validate and plan (JSON)", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeVersionManifest(dir, 3);

    for (const command of ["validate", "plan"] as const) {
      const capture = captureIo();
      const exit = await runCli([command, manifestPath, "--json"], capture.io, {
        env: {},
      });
      expect(exit).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);

      const payload = JSON.parse(capture.stdoutLines.join("\n")) as {
        ok: boolean;
        exitCode: number;
        diagnostics: { code: string; path: string; message: string }[];
      };
      expect(payload.ok).toBe(false);
      expect(payload.exitCode).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
      expect(payload.diagnostics).toHaveLength(1);
      expect(payload.diagnostics[0]?.code).toBe("UNSUPPORTED_VERSION");
      expect(payload.diagnostics[0]?.path).toBe("version");
      expect(payload.diagnostics[0]?.message).toBe(
        "Unsupported manifest version 3; expected 1 or 2.",
      );
    }
  });

  it("renders the coded version diagnostic in human validate output", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeVersionManifest(dir, 999999);
    const capture = captureIo();

    const exit = await runCli(["validate", manifestPath], capture.io, { env: {} });

    expect(exit).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(capture.stdoutLines).toEqual([]);
    expect(capture.stderrLines.join("\n")).toContain("Validation failed (1 error(s)):");
    expect(capture.stderrLines.join("\n")).toContain(
      "- [schema:UNSUPPORTED_VERSION] version: Unsupported manifest version 999999; expected 1 or 2.",
    );
  });
});
