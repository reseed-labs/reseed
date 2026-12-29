import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

/** SHA-256 network ID of the refused mainnet passphrase (stored as hash only). */
const REFUSED_MAINNET_NETWORK_ID_HEX =
  "7ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979";

interface PackageJsonShape {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface TsConfigShape {
  extends?: string;
  compilerOptions?: Record<string, unknown>;
}

function readJson(relativePath: string): unknown {
  const fullPath = join(ROOT, relativePath);
  return JSON.parse(readFileSync(fullPath, "utf8")) as unknown;
}

function readPackageJson(relativePath: string): PackageJsonShape {
  return readJson(relativePath) as PackageJsonShape;
}

function readTsConfig(relativePath: string): TsConfigShape {
  return readJson(relativePath) as TsConfigShape;
}

function collectFiles(dir: string, exts: readonly string[]): string[] {
  const fullDir = join(ROOT, dir);
  if (!existsSync(fullDir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") {
      continue;
    }
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(rel, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(rel);
    }
  }
  return results;
}

describe("AGENTS.md governance boundaries", () => {
  it("keeps generated review artifacts outside ESLint while linting workspace sources", async () => {
    const eslint = new ESLint({ cwd: ROOT });
    await expect(eslint.isPathIgnored("artifacts/review/generated.cjs")).resolves.toBe(true);
    await expect(eslint.isPathIgnored("apps/cli/src/cli.ts")).resolves.toBe(false);
  });

  it("preserves the base Code Owner and scopes shared SDK and release ownership", () => {
    const rules = readFileSync(join(ROOT, ".github/CODEOWNERS"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => line.split(/\s+/));

    expect(rules[0]).toEqual(["*", "@codedbytejas"]);
    for (const [path, ...owners] of rules) {
      expect(owners, path).toContain("@codedbytejas");
    }

    expect(rules).toContainEqual(["/packages/stellar/", "@codedbytejas", "@dikshachavan005-collab"]);
    expect(rules).toContainEqual(["/release/", "@codedbytejas", "@dikshachavan005-collab"]);
    expect(rules).toContainEqual([
      "/.github/workflows/attest-candidate.yml", "@codedbytejas", "@dikshachavan005-collab",
    ]);
    expect(rules).toContainEqual(["/.github/CODEOWNERS", "@codedbytejas"]);
    expect(rules.at(-1)).toEqual(["/packages/stellar/src/derivation.ts", "@codedbytejas"]);
  });

  it("establishes packages/stellar, packages/core, and apps/cli with pinned SDK", () => {
    const rootPkg = readPackageJson("package.json");
    const stellarPkg = readPackageJson("packages/stellar/package.json");
    const corePkg = readPackageJson("packages/core/package.json");
    const cliPkg = readPackageJson("apps/cli/package.json");

    expect(rootPkg.dependencies?.["@stellar/stellar-sdk"]).toBeUndefined();
    expect(rootPkg.devDependencies?.["@stellar/stellar-sdk"]).toBeUndefined();
    expect(corePkg.dependencies?.["@stellar/stellar-sdk"]).toBeUndefined();
    expect(cliPkg.dependencies?.["@stellar/stellar-sdk"]).toBeUndefined();

    const policy = readJson("release/stellar-sdk.json") as { version: string; integrity: string };
    expect(policy.version).toMatch(/^\d+\.\d+\.\d+-reseed-fetch\.\d+$/);
    const archive = `artifacts/stellar-sdk/stellar-stellar-sdk-${policy.version}.tgz`;
    expect(stellarPkg.dependencies?.["@stellar/stellar-sdk"]).toBe(`file:../../${archive}`);
    const lock = readJson("package-lock.json") as { packages: Record<string, {
      resolved?: string; version?: string; integrity?: string;
    }> };
    const sdkPaths = Object.keys(lock.packages).filter((path) => path.endsWith("node_modules/@stellar/stellar-sdk"));
    expect(sdkPaths).toEqual(["packages/stellar/node_modules/@stellar/stellar-sdk"]);
    expect(lock.packages["packages/stellar/node_modules/@stellar/stellar-sdk"]).toMatchObject({
      resolved: `file:${archive}`, version: policy.version, integrity: policy.integrity,
    });
    expect(`sha512-${createHash("sha512").update(readFileSync(join(ROOT, archive))).digest("base64")}`)
      .toBe(policy.integrity);
  });

  it("enforces strict TypeScript configuration across all workspaces", () => {
    const base = readTsConfig("tsconfig.base.json");
    const opts = base.compilerOptions ?? {};

    expect(opts["strict"]).toBe(true);
    expect(opts["noImplicitAny"]).toBe(true);
    expect(opts["strictNullChecks"]).toBe(true);
    expect(opts["noUncheckedIndexedAccess"]).toBe(true);
    expect(opts["exactOptionalPropertyTypes"]).toBe(true);
    expect(opts["useUnknownInCatchVariables"]).toBe(true);
    expect(opts["isolatedModules"]).toBe(true);
    expect(opts["verbatimModuleSyntax"]).toBe(true);

    for (const tsconfigPath of [
      "packages/stellar/tsconfig.json",
      "packages/core/tsconfig.json",
      "apps/cli/tsconfig.json",
    ]) {
      const ws = readTsConfig(tsconfigPath);
      expect(ws.extends).toMatch(/tsconfig\.base\.json$/);
    }
  });

  it("has zero @stellar/stellar-sdk imports outside packages/stellar", () => {
    const filesOutsideStellar = [
      ...collectFiles("packages/core", [".ts", ".mts", ".cts", ".js"]),
      ...collectFiles("apps/cli", [".ts", ".mts", ".cts", ".js"]),
      ...collectFiles("test", [".ts", ".mts", ".cts", ".js"]),
    ];

    for (const file of filesOutsideStellar) {
      const contents = readFileSync(join(ROOT, file), "utf8");
      expect(contents, `${file} must not import @stellar/stellar-sdk`).not.toMatch(
        /^\s*(?:import|export)\b[^\n;]*\bfrom\s+["']@stellar\/stellar-sdk/m,
      );
      expect(contents, `${file} must not side-effect import @stellar/stellar-sdk`).not.toMatch(
        /^\s*import\s+["']@stellar\/stellar-sdk/m,
      );
      expect(contents, `${file} must not require @stellar/stellar-sdk`).not.toMatch(
        /^\s*[^/\n]*require\(["']@stellar\/stellar-sdk/m,
      );
    }
  });

  it("refuses the mainnet passphrase in code, tests, and documentation", () => {
    const checkedFiles = [
      ...collectFiles("packages", [".ts", ".md", ".json"]),
      ...collectFiles("apps", [".ts", ".md", ".json"]),
      ...collectFiles("docs", [".md"]),
      ...collectFiles("test", [".ts"]),
      "AGENTS.md",
      "README.md",
    ];

    for (const file of checkedFiles) {
      const content = readFileSync(join(ROOT, file), "utf8");
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        // Hash every double-quoted or backticked phrase to catch literal passphrase without embedding it.
        const candidates = [
          ...trimmed.matchAll(/["'`]([^"'`]{10,120})["'`]/g),
        ].map((m) => m[1] ?? "");
        for (const candidate of candidates) {
          const hash = createHash("sha256").update(candidate, "utf8").digest("hex");
          expect(hash, `Refused mainnet passphrase found in ${file}`).not.toBe(
            REFUSED_MAINNET_NETWORK_ID_HEX,
          );
        }
      }
    }
  });

  // Targeted timeout: each lintText call initializes type-aware ESLint
  // (typescript-eslint project service), which exceeds Vitest's default 5s
  // test timeout on slower Windows CI runners (observed ~6s). All other
  // tests keep the default timeout.
  it("enforces SDK encapsulation, Horizon ban, and RPC JSON-view ban via ESLint", async () => {
    const eslint = new ESLint({ cwd: ROOT });

    const [sdkViolation] = await eslint.lintText(
      `import { Keypair } from "@stellar/stellar-sdk";\nexport const x = Keypair.random();\n`,
      { filePath: join(ROOT, "packages/core/src/index.ts") },
    );
    expect(sdkViolation?.messages.some((m) => m.ruleId === "no-restricted-imports")).toBe(true);

    const [cliSdkViolation] = await eslint.lintText(
      `import { rpc } from "@stellar/stellar-sdk/rpc";\nexport const s = rpc;\n`,
      { filePath: join(ROOT, "apps/cli/src/index.ts") },
    );
    expect(cliSdkViolation?.messages.some((m) => m.ruleId === "no-restricted-imports")).toBe(true);

    const [horizonImportViolation] = await eslint.lintText(
      `import { Horizon } from "@stellar/stellar-sdk";\nexport const h = Horizon;\n`,
      { filePath: join(ROOT, "packages/stellar/src/index.ts") },
    );
    expect(
      horizonImportViolation?.messages.some(
        (m) => m.ruleId === "no-restricted-imports" || m.ruleId === "no-restricted-syntax",
      ),
    ).toBe(true);

    const [horizonUrlViolation] = await eslint.lintText(
      `export const url = "https://horizon-testnet.stellar.org";\n`,
      { filePath: join(ROOT, "packages/core/src/index.ts") },
    );
    expect(horizonUrlViolation?.messages.some((m) => m.ruleId === "no-restricted-syntax")).toBe(
      true,
    );

    const [jsonViewViolation] = await eslint.lintText(
      `export const req = { xdrFormat: "json" };\n`,
      { filePath: join(ROOT, "packages/stellar/src/index.ts") },
    );
    expect(jsonViewViolation?.messages.some((m) => m.ruleId === "no-restricted-syntax")).toBe(true);

    const [validStellarImport] = await eslint.lintText(
      `import { Networks } from "@stellar/stellar-sdk";\nexport const net = Networks.TESTNET;\n`,
      { filePath: join(ROOT, "packages/stellar/src/index.ts") },
    );
    expect(validStellarImport?.messages ?? []).toEqual([]);
  }, 30_000);
});
