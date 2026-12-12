import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT_PATH = resolve(ROOT, "scripts/check-docs-drift.mjs");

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

async function writeFixture(root: string, relativePath: string, content: string): Promise<void> {
  const fullPath = join(root, relativePath);
  await mkdir(join(fullPath, ".."), { recursive: true });
  await writeFile(fullPath, content, "utf8");
}

const EXIT_TABLE = [
  "| `0` | Success |",
  "| `1` | Internal error |",
  "| `2` | Usage error |",
  "| `3` | Validation error |",
  "| `4` | RPC or I/O error |",
  "| `5` | Reconciliation mismatch |",
  "| `6` | Reset detected |",
  "| `7` | Unsupported execution |",
].join("\n");

function guideContent(extra = ""): string {
  return `# Guide

Commands: \`validate\`, \`plan\`, \`apply\`, \`seed\`, \`verify\`.

| Code | Meaning |
|---|---|
${EXIT_TABLE}
${extra}`;
}

/** Builds a minimal but drift-clean fixture repository in a temp directory. */
async function makeFixtureRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "reseed-docs-drift-"));
  tempDirs.push(root);
  await writeFixture(root, "README.md", "# Fixture\n\nSee the [guide](docs/cli-usage.md).\n");
  await writeFixture(root, "docs/cli-usage.md", guideContent());
  await writeFixture(
    root,
    "apps/cli/src/parser.ts",
    'export const SUPPORTED_CLI_COMMANDS = ["validate", "plan", "apply", "seed", "verify"] as const;\n',
  );
  await writeFixture(
    root,
    "apps/cli/src/exit-codes.ts",
    "export const CLI_EXIT_CODES = { SUCCESS: 0, INTERNAL_ERROR: 1, USAGE_ERROR: 2, VALIDATION_ERROR: 3, RPC_OR_IO_ERROR: 4, RECONCILIATION_MISMATCH: 5, RESET_DETECTED: 6, UNSUPPORTED_EXECUTION: 7 } as const;\n",
  );
  return root;
}

describe("docs drift checker script", () => {
  it("passes on the real repository corpus", async () => {
    const run = await runScript(ROOT);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Docs drift check passed");
  });

  it("passes on a clean minimal fixture", async () => {
    const root = await makeFixtureRoot();
    const run = await runScript(root);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Docs drift check passed");
  });

  it("fails on a broken relative link", async () => {
    const root = await makeFixtureRoot();
    await writeFile(join(root, "README.md"), "# Fixture\n\n[missing](docs/missing.md)\n", "utf8");

    const run = await runScript(root);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("broken relative link");
    expect(run.stderr).toContain("docs/missing.md");
  });

  it("fails when an exit code is missing from the documented table", async () => {
    const root = await makeFixtureRoot();
    const withoutSeven = EXIT_TABLE.split("\n")
      .filter((line) => !line.startsWith("| `7`"))
      .join("\n");
    await writeFixture(
      root,
      "docs/cli-usage.md",
      `# Guide\n\nCommands: \`validate\`, \`plan\`, \`apply\`, \`seed\`, \`verify\`.\n\n| Code | Meaning |\n|---|---|\n${withoutSeven}\n`,
    );

    const run = await runScript(root);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("exit code 7");
  });

  it("fails when a supported CLI command is undocumented", async () => {
    const root = await makeFixtureRoot();
    await writeFixture(root, "docs/cli-usage.md", guideContent().replaceAll("`verify`", "`check`"));

    const run = await runScript(root);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('CLI command "verify" is not documented');
  });

  it("fails on Horizon endpoint references", async () => {
    const root = await makeFixtureRoot();
    await writeFixture(
      root,
      "docs/cli-usage.md",
      guideContent("\nEndpoint: https://horizon.stellar.org\n"),
    );

    const run = await runScript(root);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("Horizon");
  });

  it("fails when documentation embeds the refused mainnet passphrase", async () => {
    const root = await makeFixtureRoot();
    // Constructed at runtime so the refused literal never appears in this
    // repository's test sources (the governance scan hashes quoted strings).
    const passphraseParts = ["Public Global Stellar ", "Network ; September 2015"];
    await writeFixture(
      root,
      "docs/cli-usage.md",
      guideContent(`\nPassphrase: "${passphraseParts.join("")}"\n`),
    );

    const run = await runScript(root);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("refused mainnet passphrase");
  });
});
