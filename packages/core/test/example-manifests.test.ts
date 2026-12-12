import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  resolveManifestReferences,
  validateManifestSchema,
  type ManifestDiagnostic,
} from "../src/index.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const FIXTURE_NAMES = [
  "valid-minimal.json",
  "invalid-network.json",
  "invalid-account-reference.json",
] as const;

function loadFixture(name: (typeof FIXTURE_NAMES)[number]): Record<string, unknown> {
  const text = readFileSync(resolve(ROOT, "examples/manifests", name), "utf8");
  const parsed = JSON.parse(text) as unknown;
  expect(typeof parsed).toBe("object");
  expect(parsed).not.toBeNull();
  expect(Array.isArray(parsed)).toBe(false);
  return parsed as Record<string, unknown>;
}

function hasDiag(
  diagnostics: readonly ManifestDiagnostic[],
  code: string,
  path: string,
): ManifestDiagnostic {
  const found = diagnostics.find((d) => d.code === code && d.path === path);
  expect(found, `expected ${code} at ${path}`).toBeDefined();
  return found as ManifestDiagnostic;
}

describe("example manifest fixtures", () => {
  it("keeps every fixture free of seed and secret material", () => {
    for (const name of FIXTURE_NAMES) {
      const fixture = loadFixture(name);
      expect(fixture, name).not.toHaveProperty("seed");
      expect(JSON.stringify(fixture)).not.toMatch(/(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/);
    }
  });

  it("validates and resolves valid-minimal.json", () => {
    const fixture = loadFixture("valid-minimal.json");
    expect(Object.keys(fixture).sort()).toEqual(["accounts", "network", "version"]);

    const schemaResult = validateManifestSchema(fixture);
    expect(schemaResult.ok).toBe(true);
    if (schemaResult.ok) {
      const resolution = resolveManifestReferences(schemaResult.manifest);
      expect(resolution.ok).toBe(true);
      if (resolution.ok) {
        expect(resolution.resolved.accounts).toHaveLength(1);
        expect(resolution.resolved.accounts[0]?.alias).toBe("admin");
      }
    }
  });

  it("rejects invalid-network.json with MAINNET_REFUSED at schema validation", () => {
    const fixture = loadFixture("invalid-network.json");
    expect(fixture["network"]).toBe("mainnet");

    const schemaResult = validateManifestSchema(fixture);
    expect(schemaResult.ok).toBe(false);
    if (!schemaResult.ok) {
      const diagnostic = hasDiag(schemaResult.diagnostics, "MAINNET_REFUSED", "network");
      expect(diagnostic.severity).toBe("error");
      expect(diagnostic.phase).toBe("schema");
    }
  });

  it("passes schema but fails resolution for invalid-account-reference.json", () => {
    const fixture = loadFixture("invalid-account-reference.json");
    expect(fixture["network"]).toBe("testnet");

    const schemaResult = validateManifestSchema(fixture);
    expect(schemaResult.ok).toBe(true);
    if (schemaResult.ok) {
      const resolution = resolveManifestReferences(schemaResult.manifest);
      expect(resolution.ok).toBe(false);
      if (!resolution.ok) {
        const diagnostic = hasDiag(
          resolution.diagnostics,
          "MISSING_REFERENCE",
          "payments[0].to",
        );
        expect(diagnostic.phase).toBe("resolver");
        expect(diagnostic.message).toContain('"missing-recipient"');
        expect(diagnostic.message).toContain('Referenced account');
      }
    }
  });
});
