import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const OWNER = "@codedbytejas";
const CO_OWNER = "@dikshachavan005-collab";
const SOURCE = readFileSync(join(ROOT, ".github/CODEOWNERS"), "utf8");

const SHARED_PATHS = [
  "docs/fetch-sdk-distribution.md",
  "docs/package-distribution.md",
  "packages/stellar/src/clawback-evidence.ts",
  "packages/stellar/src/offer-evidence.ts",
  "packages/stellar/src/path-payment-evidence.ts",
  "packages/stellar/src/pool-evidence.ts",
  "packages/stellar/src/sponsorship-evidence.ts",
  "packages/stellar/src/xdr.ts",
  "packages/stellar/test/xdr.test.ts",
];

const OWNER_ONLY_PATHS = [
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  ".github/actions/reseed/action.yml",
  ".github/actions/reseed/run.mjs",
  ".github/workflows/attest-candidate.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/e2e-quickstart.yml",
  ".github/workflows/prepare-release.yml",
  ".github/workflows/reseed-testnet.yml",
  ".github/workflows/reseed-validate.yml",
  ".github/workflows/testnet-smoke.yml",
  ".github/workflows/npm-stage.yml", // The inactive template would land here.
  ".gitattributes",
  "AGENTS.md",
  "apps/cli/package.json",
  "docs/adr/0019-build-provenance.md",
  "docs/adr/0020-npm-staging.md",
  "docs/adr/0024-fetch-only-stellar-sdk.md",
  "docs/maintainer-guide.md",
  "docs/release-readiness.md",
  "docs/security-model.md",
  "docs/supply-chain.md",
  "eslint.config.mjs",
  "package.json",
  "package-lock.json",
  "packages/core/package.json",
  "packages/stellar/package.json",
  "packages/stellar/src/derivation.ts",
  "packages/stellar/src/networks.ts",
  "packages/stellar/src/rpc-client.ts",
  "packages/stellar/src/signing.ts",
  "packages/stellar/src/transactions.ts",
  "release/stellar-sdk-stage-lock.json",
  "release/stellar-sdk.json",
  "release/templates/npm-stage.yml",
  "scripts/prepare-stellar-sdk.mjs",
  "scripts/retrospective-diff.mjs",
  "scripts/review-candidate.mjs",
  "scripts/security-lib.mjs",
  "scripts/security-verify.mjs",
  "test/codeowners.test.ts",
  "test/governance-boundaries.test.ts",
];

interface Rule {
  readonly pattern: string;
  readonly owners: readonly string[];
}

function validatePath(pattern: string): void {
  const directory = pattern.endsWith("/");
  const segments = pattern.slice(1, directory ? -1 : undefined).split("/");
  let parent = ROOT;
  for (const [index, segment] of segments.entries()) {
    // Compare names directly so a case error fails on case-insensitive filesystems.
    const entry = readdirSync(parent, { withFileTypes: true }).find((item) => item.name === segment);
    const requireDirectory = directory || index < segments.length - 1;
    if (!entry || (requireDirectory ? !entry.isDirectory() : !entry.isFile())) {
      throw new Error(`Invalid CODEOWNERS path: ${pattern}`);
    }
    parent = join(parent, segment);
  }
}

function parseRules(source: string): Rule[] {
  const rules: Rule[] = [];
  const patterns = new Set<string>();

  for (const line of source.split(/\r?\n/)) {
    const text = line.split("#", 1)[0]?.trim();
    if (!text) continue;
    const [input = "", ...owners] = text.split(/\s+/);
    // Limit the policy to the default, rooted paths and trailing directory
    // globs. Reject other syntax until its matching behavior can be tested.
    const pattern = input.endsWith("/**") ? input.slice(0, -2) : input;
    if (pattern !== "*" && !/^\/(?:[\w.-]+\/)*[\w.-]+\/?$/.test(pattern)) {
      throw new Error(`Unsupported CODEOWNERS pattern: ${input}`);
    }
    if (patterns.has(pattern)) throw new Error(`Duplicate CODEOWNERS pattern: ${input}`);
    patterns.add(pattern);
    if (pattern !== "*") validatePath(pattern);
    rules.push({ pattern, owners });
  }

  return rules;
}

function effectiveOwners(rules: readonly Rule[], path: string): readonly string[] {
  const rootedPath = `/${path}`;
  // GitHub uses the last matching rule, including an ownerless match.
  // https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners#codeowners-syntax
  return rules.findLast(({ pattern }) =>
    pattern === "*" || pattern === rootedPath ||
    (pattern.endsWith("/") && rootedPath.startsWith(pattern)),
  )?.owners ?? [];
}

function assertCodeownersPolicy(source: string): void {
  const rules = parseRules(source);
  expect(rules[0]).toEqual({ pattern: "*", owners: [OWNER] });
  for (const path of OWNER_ONLY_PATHS) {
    expect(effectiveOwners(rules, path), path).toEqual([OWNER]);
  }
  for (const path of SHARED_PATHS) {
    expect(effectiveOwners(rules, path), path).toEqual([OWNER, CO_OWNER]);
  }
  for (const { pattern, owners } of rules) {
    const shared = SHARED_PATHS.includes(pattern.slice(1));
    expect(owners, pattern).toEqual(shared ? [OWNER, CO_OWNER] : [OWNER]);
  }
}

describe("CODEOWNERS policy", () => {
  it("enforces the effective owner list for each sensitive and shared path", () => {
    assertCodeownersPolicy(SOURCE);
  });

  it.each([
    ["/.github/** @codedbytejas @dikshachavan005-collab", "Duplicate CODEOWNERS pattern"],
    ["/.github/CODEOWNERS @dikshachavan005-collab", "Duplicate CODEOWNERS pattern"],
    ["/.github/workflows/** @codedbytejas @dikshachavan005-collab", ".github/workflows/attest-candidate.yml"],
    ["/packages/stellar/src/** @codedbytejas @dikshachavan005-collab", "packages/stellar/src/derivation.ts"],
    ["/docs/** @codedbytejas", "docs/fetch-sdk-distribution.md"],
    ["/.github/workflows/Attest-candidate.yml @codedbytejas", "Invalid CODEOWNERS path"],
    ["/scripts/typo.mjs @codedbytejas", "Invalid CODEOWNERS path"],
    ["/scripts/security-verify.mjs/ @codedbytejas", "Invalid CODEOWNERS path"],
    ["/.github/workflows/attest-candidate.yml", ".github/workflows/attest-candidate.yml"],
  ])("rejects the appended rule %s", (mutation, expected) => {
    expect(() => {
      assertCodeownersPolicy(`${SOURCE}\n${mutation}\n`);
    }).toThrow(expected);
  });
});
