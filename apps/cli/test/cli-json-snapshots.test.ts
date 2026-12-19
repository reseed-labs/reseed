import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLI_EXIT_CODES, runCli } from "../src/index.js";

// TEST-ONLY: deterministic inline root entropy for these fixtures; never use in production.
const TEST_ONLY_INLINE_SEED = "reseed-json-snapshot-test-only-seed-v1";
// TEST-ONLY: fake secret-shaped value used only to prove redaction; not a real key.
const TEST_ONLY_FAKE_SECRET = `S${"D".repeat(55)}`;

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-cli-json-snapshot-"));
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

interface CapturedIo {
  readonly stdoutLines: string[];
  readonly stderrLines: string[];
  readonly io: {
    readonly stdout: (line: string) => void;
    readonly stderr: (line: string) => void;
  };
}

function captureIo(): CapturedIo {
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

function readJsonOutput(capture: CapturedIo): Record<string, unknown> {
  const output = capture.stdoutLines.join("\n");
  expect(output.length).toBeGreaterThan(0);
  return JSON.parse(output) as Record<string, unknown>;
}

function expectNoSecretLeakage(capture: CapturedIo): void {
  const output = [...capture.stdoutLines, ...capture.stderrLines].join("\n");
  expect(output).not.toContain(TEST_ONLY_INLINE_SEED);
  expect(output).not.toContain(TEST_ONLY_FAKE_SECRET);
  expect(output).not.toMatch(/S[A-Z2-7]{55}/);
}

/** Escapes backslashes exactly as JSON.stringify would, for Windows temp paths. */
function escapeBackslashesForJson(value: string): string {
  return value.replaceAll("\\", "\\\\");
}

/** Canonicalizes the path separator after <tmp> so snapshots match on every OS. */
function normalizeTempSeparator(value: string): string {
  const canonical = `<tmp>${posix.sep}`;
  return value
    .replaceAll(`<tmp>${escapeBackslashesForJson(win32.sep)}`, canonical)
    .replaceAll(`<tmp>${win32.sep}`, canonical);
}

function normalizeTempPath(
  payload: Record<string, unknown>,
  tempDir: string,
): Record<string, unknown> {
  const errorValue = payload["error"];
  if (typeof errorValue !== "object" || errorValue === null || Array.isArray(errorValue)) {
    return payload;
  }
  const errorRecord = errorValue as Record<string, unknown>;
  const message = errorRecord["message"];
  if (typeof message !== "string") {
    return payload;
  }
  return {
    ...payload,
    error: {
      ...errorRecord,
      // Replace the raw path and its JSON-escaped form without hard-coded separators.
      message: normalizeTempSeparator(
        message
          .replaceAll(tempDir, "<tmp>")
          .replaceAll(escapeBackslashesForJson(tempDir), "<tmp>"),
      ),
    },
  };
}

function validManifest(): Record<string, unknown> {
  return {
    version: 1,
    network: "testnet",
    seed: {
      mode: "inlineTestSeed",
      value: TEST_ONLY_INLINE_SEED,
      testOnly: true,
    },
    accounts: [
      {
        alias: "deployer",
        source: "derived",
        funding: { method: "friendbot" },
      },
      {
        alias: "issuer",
        source: "derived",
        funding: {
          method: "createAccount",
          from: "deployer",
          startingBalance: "25",
        },
      },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
    trustlines: [{ account: "deployer", asset: "usdc", limit: "1000" }],
  };
}

async function writeManifest(
  dir: string,
  name: string,
  manifest: Record<string, unknown>,
): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, JSON.stringify(manifest), "utf8");
  return path;
}

describe("CLI --json output snapshots", () => {
  it("snapshots a valid validate payload", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeManifest(dir, "valid.validate.json", validManifest());

    const capture = captureIo();
    expect(await runCli(["validate", manifestPath, "--json"], capture.io)).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );

    const payload = readJsonOutput(capture);
    expect(Object.keys(payload)).toEqual([
      "ok",
      "command",
      "exitCode",
      "version",
      "network",
      "summary",
      "diagnostics",
    ]);
    expectNoSecretLeakage(capture);
    expect(payload).toMatchInlineSnapshot(`
      {
        "command": "validate",
        "diagnostics": [],
        "exitCode": 0,
        "network": "testnet",
        "ok": true,
        "summary": {
          "accounts": 2,
          "assets": 1,
          "payments": 0,
          "sacs": 0,
          "trustlines": 1,
        },
        "version": 1,
      }
    `);
  });

  it("snapshots a schema-error validate payload without a network field", async () => {
    const dir = await makeTempDir();
    const manifest = { ...validManifest(), version: 3 };
    const manifestPath = await writeManifest(dir, "schema-error.validate.json", manifest);

    const capture = captureIo();
    expect(await runCli(["validate", manifestPath, "--json"], capture.io)).toBe(
      CLI_EXIT_CODES.VALIDATION_ERROR,
    );

    const payload = readJsonOutput(capture);
    expect(Object.keys(payload)).toEqual(["ok", "command", "exitCode", "diagnostics"]);
    expect(payload["network"]).toBeUndefined();
    expectNoSecretLeakage(capture);
    expect(payload).toMatchInlineSnapshot(`
      {
        "command": "validate",
        "diagnostics": [
          {
            "code": "UNSUPPORTED_VERSION",
            "message": "Unsupported manifest version 3; expected 1 or 2.",
            "path": "version",
            "phase": "schema",
            "severity": "error",
          },
        ],
        "exitCode": 3,
        "ok": false,
      }
    `);
  });

  it("snapshots a reference-error validate payload", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeManifest(dir, "reference-error.validate.json", {
      version: 1,
      network: "testnet",
      seed: {
        mode: "inlineTestSeed",
        value: TEST_ONLY_INLINE_SEED,
        testOnly: true,
      },
      accounts: [{ alias: "deployer", source: "derived" }],
      trustlines: [{ account: "missing-account", asset: "missing-asset" }],
    });

    const capture = captureIo();
    expect(await runCli(["validate", manifestPath, "--json"], capture.io)).toBe(
      CLI_EXIT_CODES.VALIDATION_ERROR,
    );

    const payload = readJsonOutput(capture);
    expect(Object.keys(payload)).toEqual([
      "ok",
      "command",
      "exitCode",
      "network",
      "diagnostics",
    ]);
    expectNoSecretLeakage(capture);
    expect(payload).toMatchInlineSnapshot(`
      {
        "command": "validate",
        "diagnostics": [
          {
            "code": "MISSING_REFERENCE",
            "message": "Referenced account "missing-account" does not exist in manifest.",
            "path": "trustlines[0].account",
            "phase": "resolver",
            "severity": "error",
          },
          {
            "code": "MISSING_REFERENCE",
            "message": "Referenced asset "missing-asset" does not exist in manifest.",
            "path": "trustlines[0].asset",
            "phase": "resolver",
            "severity": "error",
          },
        ],
        "exitCode": 3,
        "network": "testnet",
        "ok": false,
      }
    `);
  });

  it("snapshots mainnet refusal without leaking the secret-shaped seed", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeManifest(dir, "mainnet.validate.json", {
      version: 1,
      network: "mainnet",
      seed: {
        mode: "inlineTestSeed",
        value: TEST_ONLY_FAKE_SECRET,
        testOnly: true,
      },
      accounts: [{ alias: "deployer", source: "derived" }],
    });

    const capture = captureIo();
    expect(await runCli(["validate", manifestPath, "--json"], capture.io)).toBe(
      CLI_EXIT_CODES.VALIDATION_ERROR,
    );

    const payload = readJsonOutput(capture);
    expect(Object.keys(payload)).toEqual(["ok", "command", "exitCode", "diagnostics"]);
    expect(payload).toMatchObject({
      ok: false,
      command: "validate",
      exitCode: CLI_EXIT_CODES.VALIDATION_ERROR,
    });
    const diagnostics = payload["diagnostics"];
    expect(Array.isArray(diagnostics)).toBe(true);
    expect(
      (diagnostics as readonly { readonly code: string }[]).map(
        (diagnostic) => diagnostic.code,
      ),
    ).toEqual(["MAINNET_REFUSED", "SECRET_NOT_ALLOWED"]);
    expectNoSecretLeakage(capture);
    expect(payload).toMatchInlineSnapshot(`
      {
        "command": "validate",
        "diagnostics": [
          {
            "code": "MAINNET_REFUSED",
            "message": "Mainnet is explicitly refused by Reseed governance (AGENTS.md).",
            "path": "network",
            "phase": "schema",
            "severity": "error",
          },
          {
            "code": "SECRET_NOT_ALLOWED",
            "message": "Inline seed must not be a raw Stellar "S..." secret key; supply dedicated test-only root entropy.",
            "path": "seed.value",
            "phase": "schema",
            "severity": "error",
          },
        ],
        "exitCode": 3,
        "ok": false,
      }
    `);
  });

  it("snapshots a valid multi-wave plan payload deterministically", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeManifest(dir, "valid.plan.json", validManifest());

    const firstCapture = captureIo();
    expect(await runCli(["plan", manifestPath, "--json"], firstCapture.io)).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );
    const secondCapture = captureIo();
    expect(await runCli(["plan", manifestPath, "--json"], secondCapture.io)).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );

    const payload = readJsonOutput(firstCapture);
    expect(Object.keys(payload)).toEqual([
      "ok",
      "command",
      "exitCode",
      "network",
      "waveCount",
      "steps",
      "preview",
      "diagnostics",
    ]);
    const steps = payload["steps"];
    expect(Array.isArray(steps)).toBe(true);
    expect(
      (steps as readonly { readonly id: string }[]).map((step) => step.id),
    ).toEqual(["account:deployer", "account:issuer", "asset:usdc", "trustline:0"]);
    expect(readJsonOutput(secondCapture)["steps"]).toEqual(steps);
    expect(readJsonOutput(secondCapture)["preview"]).toEqual(payload["preview"]);
    const { preview, ...legacyPayload } = payload;
    expect(preview).toMatchObject({ observation: "static", summary: { stepCount: 4 } });
    expectNoSecretLeakage(firstCapture);
    expect(legacyPayload).toMatchInlineSnapshot(`
      {
        "command": "plan",
        "diagnostics": [],
        "exitCode": 0,
        "network": "testnet",
        "ok": true,
        "steps": [
          {
            "dependsOn": [],
            "id": "account:deployer",
            "kind": "account",
            "path": "accounts[0]",
            "wave": 0,
          },
          {
            "dependsOn": [
              "account:deployer",
            ],
            "id": "account:issuer",
            "kind": "account",
            "path": "accounts[1]",
            "wave": 1,
          },
          {
            "dependsOn": [
              "account:issuer",
            ],
            "id": "asset:usdc",
            "kind": "asset",
            "path": "assets[0]",
            "wave": 2,
          },
          {
            "dependsOn": [
              "account:deployer",
              "asset:usdc",
            ],
            "id": "trustline:0",
            "kind": "trustline",
            "path": "trustlines[0]",
            "wave": 3,
          },
        ],
        "waveCount": 4,
      }
    `);
  });

  it("compares standalone plans offline and rejects invalid comparisons", async () => {
    const dir = await makeTempDir();
    const manifest = await writeManifest(dir, "base.json", validManifest());
    const other = await writeManifest(dir, "other.json", validManifest());
    const capture = captureIo();
    expect(await runCli(["plan", manifest, "--compare", other, "--json"], capture.io, {
      createRpcClient: () => { throw new Error("Unexpected RPC"); },
    })).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(readJsonOutput(capture)["comparison"]).toMatchObject({ added: [], removed: [], changed: [] });
    const invalid = await writeManifest(dir, "invalid.json", { version: 1, network: "mainnet" });
    const rejected = captureIo();
    expect(await runCli(["plan", manifest, "--compare", invalid, "--json"], rejected.io)).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(readJsonOutput(rejected)["error"]).toMatchObject({ code: "PLAN_COMPARISON_INVALID" });
    expectNoSecretLeakage(capture);
  });

  it("snapshots a dependency-cycle plan payload without steps or waveCount", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeManifest(dir, "cycle.plan.json", {
      version: 1,
      network: "testnet",
      seed: {
        mode: "inlineTestSeed",
        value: TEST_ONLY_INLINE_SEED,
        testOnly: true,
      },
      accounts: [
        {
          alias: "a",
          source: "derived",
          funding: { method: "createAccount", from: "b", startingBalance: "5" },
        },
        {
          alias: "b",
          source: "derived",
          funding: { method: "createAccount", from: "a", startingBalance: "5" },
        },
      ],
    });

    const capture = captureIo();
    expect(await runCli(["plan", manifestPath, "--json"], capture.io)).toBe(
      CLI_EXIT_CODES.VALIDATION_ERROR,
    );

    const payload = readJsonOutput(capture);
    expect(Object.keys(payload)).toEqual([
      "ok",
      "command",
      "exitCode",
      "network",
      "diagnostics",
    ]);
    expect(payload["steps"]).toBeUndefined();
    expect(payload["waveCount"]).toBeUndefined();
    expect(payload).toMatchObject({
      diagnostics: [
        expect.objectContaining({
          code: "PLAN_DEPENDENCY_CYCLE",
          phase: "planner",
        }),
      ],
    });
    expectNoSecretLeakage(capture);
    expect(payload).toMatchInlineSnapshot(`
      {
        "command": "plan",
        "diagnostics": [
          {
            "code": "PLAN_DEPENDENCY_CYCLE",
            "message": "Dependency cycle detected in manifest plan: account:a -> account:b -> account:a.",
            "path": "accounts[0]",
            "phase": "planner",
            "severity": "error",
          },
        ],
        "exitCode": 3,
        "network": "testnet",
        "ok": false,
      }
    `);
  });

  it("snapshots a parser-level --json failure", async () => {
    const capture = captureIo();
    expect(await runCli(["validate", "--json"], capture.io)).toBe(
      CLI_EXIT_CODES.USAGE_ERROR,
    );

    const payload = readJsonOutput(capture);
    expect(Object.keys(payload)).toEqual(["ok", "exitCode", "error", "diagnostics"]);
    expect(payload["command"]).toBeUndefined();
    expect(payload).toMatchObject({
      ok: false,
      exitCode: CLI_EXIT_CODES.USAGE_ERROR,
      error: {
        code: "MISSING_MANIFEST_PATH",
      },
      diagnostics: [],
    });
    expectNoSecretLeakage(capture);
    expect(payload).toMatchInlineSnapshot(`
      {
        "diagnostics": [],
        "error": {
          "code": "MISSING_MANIFEST_PATH",
          "message": "Command "validate" requires a manifest JSON file path.",
        },
        "exitCode": 2,
        "ok": false,
      }
    `);
  });

  it("normalizes synthetic Windows temp paths on every platform", () => {
    const winTempDir = win32.join(
      "C:\\Users\\test",
      "AppData",
      "Local",
      "Temp",
      "reseed-cli-json-snapshot-abc",
    );
    const missingPath = win32.join(winTempDir, "does-not-exist.manifest.json");
    const payload = {
      ok: false,
      command: "validate",
      exitCode: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      error: {
        code: "MANIFEST_READ_FAILED",
        message: `Failed to read manifest file "${missingPath}": ENOENT: no such file or directory, open '${missingPath}'`,
      },
      diagnostics: [],
    };

    const normalized = normalizeTempPath(payload, winTempDir);
    const serialized = JSON.stringify(normalized);
    expect(serialized).not.toContain(winTempDir);
    expect(serialized).not.toContain(escapeBackslashesForJson(winTempDir));
    expect(serialized).toContain("<tmp>/does-not-exist.manifest.json");
    expect(serialized).not.toContain(`<tmp>${win32.sep}`);
    expect(serialized).not.toContain(`<tmp>${escapeBackslashesForJson(win32.sep)}`);
  });

  it("snapshots a runtime CliOperationError with only the temp path normalized", async () => {
    const dir = await makeTempDir();
    const missingPath = join(dir, "does-not-exist.manifest.json");

    const capture = captureIo();
    expect(await runCli(["validate", missingPath, "--json"], capture.io)).toBe(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
    );

    const payload = readJsonOutput(capture);
    expect(Object.keys(payload)).toEqual([
      "ok",
      "command",
      "exitCode",
      "error",
      "diagnostics",
    ]);
    expect(payload).toMatchObject({
      ok: false,
      command: "validate",
      exitCode: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      error: {
        code: "MANIFEST_READ_FAILED",
      },
      diagnostics: [],
    });
    const errorRecord = payload["error"] as Record<string, unknown>;
    expect(String(errorRecord["message"])).toContain(dir);
    const normalized = normalizeTempPath(payload, dir);
    const serialized = JSON.stringify(normalized);
    expect(serialized).not.toContain(dir);
    expect(serialized).not.toContain(escapeBackslashesForJson(dir));
    expect(serialized).toContain("<tmp>");
    expectNoSecretLeakage(capture);
    expect(normalized).toMatchInlineSnapshot(`
      {
        "command": "validate",
        "diagnostics": [],
        "error": {
          "code": "MANIFEST_READ_FAILED",
          "message": "Failed to read manifest file "<tmp>/does-not-exist.manifest.json": ENOENT: no such file or directory, open '<tmp>/does-not-exist.manifest.json'",
        },
        "exitCode": 4,
        "ok": false,
      }
    `);
  });
});
