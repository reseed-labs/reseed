import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deriveAccountPublicKey, type SupportedNetwork } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import { validateAndBuildExecutionPlan } from "../packages/core/src/index.js";

const ROOT = resolve(import.meta.dirname, "..");
const RECIPES_DIR = resolve(ROOT, "examples/recipes");

// Test-only derivation entropy for address-shape assertions; never funded.
const TEST_ONLY_SEED = "reseed-recipes-ci-test-seed";

function recipePaths(): string[] {
  return readdirSync(RECIPES_DIR)
    .filter((name) => name.endsWith(".manifest.json"))
    .sort()
    .map((name) => resolve(RECIPES_DIR, name));
}

describe("manifest recipes (offline CI validation)", () => {
  it("ships the asset-and-sac recipe", () => {
    const paths = recipePaths();
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.some((p) => p.endsWith("asset-and-sac.manifest.json"))).toBe(true);
  });

  it("validates, resolves, and deterministically plans every recipe", () => {
    for (const path of recipePaths()) {
      const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
      const first = validateAndBuildExecutionPlan(raw);
      const second = validateAndBuildExecutionPlan(raw);

      // Deterministic planning: identical steps, waves, and wave count.
      expect(second.steps).toEqual(first.steps);
      expect(second.waveCount).toBe(first.waveCount);
      expect(first.steps.length).toBeGreaterThan(0);

      // Topological order: every dependency lives in a strictly earlier wave.
      const waveById = new Map(first.steps.map((step) => [step.id, step.wave] as const));
      for (const step of first.steps) {
        for (const dependency of step.dependsOn) {
          const dependencyWave = waveById.get(dependency);
          expect(dependencyWave, `${step.id} depends on unknown ${dependency}`).toBeDefined();
          expect(dependencyWave as number).toBeLessThan(step.wave);
        }
      }
    }
  });

  it("keeps the asset-and-sac recipe on quickstart with env seed and test-only material", () => {
    const raw = JSON.parse(
      readFileSync(resolve(RECIPES_DIR, "asset-and-sac.manifest.json"), "utf8"),
    ) as {
      network?: unknown;
      seed?: { mode?: unknown; envVar?: unknown; testOnly?: unknown };
      accounts?: { alias?: unknown; source?: unknown }[];
      assets?: { code?: unknown }[];
      trustlines?: unknown[];
      sacs?: unknown[];
    };
    expect(raw.network).toBe("quickstart");
    expect(raw.seed).toEqual({ mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true });
    expect(JSON.stringify(raw)).not.toMatch(/(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/);
    expect(raw.assets?.some((asset) => asset.code === "USDC")).toBe(true);
    expect((raw.trustlines ?? []).length).toBeGreaterThan(0);
    expect((raw.sacs ?? []).length).toBeGreaterThan(0);

    const plan = validateAndBuildExecutionPlan(raw);
    const kinds = new Set(plan.steps.map((step) => step.kind));
    expect(kinds.has("sac")).toBe(true);
    expect(kinds.has("trustline")).toBe(true);
    expect(kinds.has("payment")).toBe(true);
  });

  it("derives non-empty G... addresses for derived recipe accounts without leaking the seed", () => {
    for (const path of recipePaths()) {
      const raw = JSON.parse(readFileSync(path, "utf8")) as {
        network: SupportedNetwork;
        accounts: { alias: string; source: string }[];
      };
      const plan = validateAndBuildExecutionPlan(raw);
      expect(JSON.stringify(plan)).not.toContain(TEST_ONLY_SEED);
      for (const account of raw.accounts) {
        if (account.source !== "derived") {
          continue;
        }
        const derived = deriveAccountPublicKey({
          rootSeed: TEST_ONLY_SEED,
          network: raw.network,
          alias: account.alias,
        });
        expect(derived.publicKey).toMatch(/^G[A-Z2-7]{55}$/);
        expect(derived.publicKey.length).toBe(56);
      }
    }
  });

  it("documents validate/plan/dry-run usage and the live SAC caveat", () => {
    const readme = readFileSync(resolve(RECIPES_DIR, "README.md"), "utf8");
    expect(readme).toContain("validate");
    expect(readme).toContain("plan");
    expect(readme).toContain("--dry-run");
    expect(readme).toContain("exit `7`");
  });
});
