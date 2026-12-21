import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  PlanBuildError,
  accountNodeId,
  accountOptionsNodeId,
  assetNodeId,
  buildExecutionPlan,
  paymentNodeId,
  sacNodeId,
  trustlineNodeId,
  validateAndBuildExecutionPlan,
  validateAndResolveManifest,
} from "../src/index.js";

// Test-only root seed vector (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-seed-vector-do-not-use-in-prod";
const TEST_PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "quickstart",
  alias: "alice",
}).publicKey;
const TEST_PK_B = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "quickstart",
  alias: "bob",
}).publicKey;

describe("packages/core DAG planner", () => {
  it("produces stable dependency-aware topological order even when resources are declared out of order", () => {
    const manifest = {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      // Reverse account funding chain order intentionally: child declared before parent/grandparent.
      accounts: [
        {
          alias: "child",
          source: "derived",
          funding: { method: "createAccount", from: "parent", startingBalance: "5" },
        },
        {
          alias: "parent",
          source: "derived",
          funding: { method: "createAccount", from: "deployer", startingBalance: "25" },
          options: {
            setFlags: ["required"],
            signers: [{ type: "account", alias: "cosigner", weight: 1 }],
          },
        },
        {
          alias: "cosigner",
          source: "external",
          publicKey: TEST_PK_A,
        },
        {
          alias: "deployer",
          source: "derived",
          funding: { method: "friendbot" },
        },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "parent" }],
      trustlines: [{ account: "child", asset: "usdc", limit: "1000" }],
      payments: [
        { from: "parent", to: "child", asset: "usdc", amount: "100" },
        { from: "deployer", to: "cosigner", asset: "native", amount: "2" },
      ],
      sacs: [
        { asset: "native", source: "deployer" },
        { asset: "usdc", source: "deployer" },
      ],
    };

    const plan = validateAndBuildExecutionPlan(manifest);
    const orderedIds = plan.steps.map((s) => s.id);

    // Every dependency must appear strictly earlier than every dependent step.
    const indexOf = (id: string) => orderedIds.indexOf(id);
    expect(indexOf(accountNodeId("deployer"))).toBeLessThan(indexOf(accountNodeId("parent")));
    expect(indexOf(accountNodeId("parent"))).toBeLessThan(indexOf(accountNodeId("child")));
    expect(indexOf(accountNodeId("parent"))).toBeLessThan(
      indexOf(accountOptionsNodeId("parent")),
    );
    expect(indexOf(accountNodeId("cosigner"))).toBeLessThan(
      indexOf(accountOptionsNodeId("parent")),
    );
    expect(indexOf(accountNodeId("parent"))).toBeLessThan(indexOf(assetNodeId("usdc")));
    expect(indexOf(assetNodeId("usdc"))).toBeLessThan(indexOf(trustlineNodeId(0)));
    expect(indexOf(accountNodeId("child"))).toBeLessThan(indexOf(trustlineNodeId(0)));
    expect(indexOf(trustlineNodeId(0))).toBeLessThan(indexOf(paymentNodeId(0)));
    expect(indexOf(assetNodeId("usdc"))).toBeLessThan(indexOf(sacNodeId(1)));
    expect(indexOf(accountNodeId("deployer"))).toBeLessThan(indexOf(sacNodeId(0)));

    // Waves reflect longest prerequisite chain depth.
    expect(plan.stepById[accountNodeId("deployer")]?.wave).toBe(0);
    expect(plan.stepById[accountNodeId("cosigner")]?.wave).toBe(0);
    expect(plan.stepById[accountNodeId("parent")]?.wave).toBe(1);
    expect(plan.stepById[accountNodeId("child")]?.wave).toBe(2);
    expect(plan.waveCount).toBe(5);
  });

  it("avoids false cycles when funder adds funded account as secondary signer", () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "deployer",
          source: "external",
          publicKey: TEST_PK_A,
          options: {
            signers: [{ type: "account", alias: "cosigner", weight: 1 }],
          },
        },
        {
          alias: "cosigner",
          source: "external",
          publicKey: TEST_PK_B,
          funding: { method: "createAccount", from: "deployer", startingBalance: "10" },
        },
      ],
    });

    const ids = plan.steps.map((s) => s.id);
    expect(ids).toEqual([
      accountNodeId("deployer"),
      accountNodeId("cosigner"),
      accountOptionsNodeId("deployer"),
    ]);
  });

  it("preserves declaration order as deterministic tie-breaker and produces identical output repeatedly", () => {
    const manifestA = {
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "alpha", source: "external", publicKey: TEST_PK_A },
        { alias: "beta", source: "external", publicKey: TEST_PK_B },
      ],
      payments: [
        { from: "alpha", to: "beta", asset: "native", amount: "1" },
        { from: "beta", to: "alpha", asset: "native", amount: "2" },
      ],
    };

    // Identical data with object keys written in reversed insertion order.
    const manifestB = {
      payments: [
        { amount: "1", asset: "native", to: "beta", from: "alpha" },
        { amount: "2", asset: "native", to: "alpha", from: "beta" },
      ],
      accounts: [
        { publicKey: TEST_PK_A, source: "external", alias: "alpha" },
        { publicKey: TEST_PK_B, source: "external", alias: "beta" },
      ],
      network: "quickstart",
      version: 1,
    };

    const plan1 = validateAndBuildExecutionPlan(manifestA);
    const plan2 = validateAndBuildExecutionPlan(manifestA);
    const planB = validateAndBuildExecutionPlan(manifestB);

    expect(JSON.stringify(plan1)).toBe(JSON.stringify(plan2));
    expect(planB.steps.map((s) => s.id)).toEqual([
      accountNodeId("alpha"),
      accountNodeId("beta"),
      paymentNodeId(0),
      paymentNodeId(1),
    ]);
  });

  it("detects 2-node and 3-node funding dependency cycles with structured diagnostics", () => {
    const twoNodeCycle = {
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "acct-a",
          source: "external",
          publicKey: TEST_PK_A,
          funding: { method: "createAccount", from: "acct-b", startingBalance: "10" },
        },
        {
          alias: "acct-b",
          source: "external",
          publicKey: TEST_PK_B,
          funding: { method: "createAccount", from: "acct-a", startingBalance: "10" },
        },
      ],
    };

    const resolvedTwo = validateAndResolveManifest(twoNodeCycle);
    const planRes = buildExecutionPlan(resolvedTwo);
    expect(planRes.ok).toBe(false);
    if (!planRes.ok) {
      expect(planRes.diagnostics[0]?.code).toBe("PLAN_DEPENDENCY_CYCLE");
      expect(planRes.diagnostics[0]?.cyclePath?.length).toBeGreaterThanOrEqual(3);
      expect(planRes.diagnostics[0]?.cyclePath?.[0]).toBe(
        planRes.diagnostics[0]?.cyclePath?.[planRes.diagnostics[0].cyclePath.length - 1],
      );
    }

    const pkC = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: "charlie",
    }).publicKey;

    const threeNodeCycle = {
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "a",
          source: "external",
          publicKey: TEST_PK_A,
          funding: { method: "createAccount", from: "b", startingBalance: "5" },
        },
        {
          alias: "b",
          source: "external",
          publicKey: TEST_PK_B,
          funding: { method: "createAccount", from: "c", startingBalance: "5" },
        },
        {
          alias: "c",
          source: "external",
          publicKey: pkC,
          funding: { method: "createAccount", from: "a", startingBalance: "5" },
        },
      ],
    };

    expect(() => validateAndBuildExecutionPlan(threeNodeCycle)).toThrow(PlanBuildError);
  });

  it("rejects missing dependencies and malformed runtime inputs cleanly without skipping", () => {
    const tamperedResolved = {
      manifest: {
        version: 1,
        network: "quickstart",
        accounts: [{ alias: "holder", source: "external", publicKey: TEST_PK_A }],
        assets: [],
        trustlines: [{ account: "holder", asset: "missing-usdc" }],
        payments: [],
        sacs: [],
      },
      accounts: [{ alias: "holder", source: "external", publicKey: TEST_PK_A, index: 0 }],
      assets: [],
      trustlines: [],
      payments: [],
      sacs: [],
    };

    const missingRes = buildExecutionPlan(tamperedResolved as never);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.diagnostics.some((d) => d.code === "PLAN_MISSING_DEPENDENCY")).toBe(true);
    }

    const malformedRes = buildExecutionPlan(null as never);
    expect(malformedRes.ok).toBe(false);
    if (!malformedRes.ok) {
      expect(malformedRes.diagnostics[0]?.code).toBe("PLAN_INVALID_INPUT");
    }
  });

  it("enforces issued-asset trustline prerequisites cleanly for issuer-to-holder and holder-to-holder payments", () => {
    // 1. Valid issuer-to-holder payment: issuer is exempt; recipient declares active trustline.
    const issuerToHolder = validateAndBuildExecutionPlan({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_A },
        { alias: "holder", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [{ account: "holder", asset: "usdc" }],
      payments: [{ from: "issuer", to: "holder", asset: "usdc", amount: "100" }],
    });
    expect(issuerToHolder.stepById[paymentNodeId(0)]?.dependsOn).toContain(trustlineNodeId(0));

    // 2. Valid holder-to-holder payment: both non-issuer sender and recipient declare active trustlines.
    const pkC = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: "holder-two",
    }).publicKey;
    const holderToHolder = validateAndBuildExecutionPlan({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_A },
        { alias: "holder-a", source: "external", publicKey: TEST_PK_B },
        { alias: "holder-b", source: "external", publicKey: pkC },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [
        { account: "holder-a", asset: "usdc", limit: "500" },
        { account: "holder-b", asset: "usdc", limit: "500" },
      ],
      payments: [{ from: "holder-a", to: "holder-b", asset: "usdc", amount: "25" }],
    });
    expect(holderToHolder.stepById[paymentNodeId(0)]?.dependsOn).toContain(trustlineNodeId(0));
    expect(holderToHolder.stepById[paymentNodeId(0)]?.dependsOn).toContain(trustlineNodeId(1));

    // 3. Missing recipient trustline -> structured PLAN_MISSING_DEPENDENCY.
    const missingRecipientTl = buildExecutionPlan(
      validateAndResolveManifest({
        version: 1,
        network: "quickstart",
        accounts: [
          { alias: "issuer", source: "external", publicKey: TEST_PK_A },
          { alias: "holder", source: "external", publicKey: TEST_PK_B },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        payments: [{ from: "issuer", to: "holder", asset: "usdc", amount: "50" }],
      }),
    );
    expect(missingRecipientTl.ok).toBe(false);
    if (!missingRecipientTl.ok) {
      expect(missingRecipientTl.diagnostics[0]?.code).toBe("PLAN_MISSING_DEPENDENCY");
      expect(missingRecipientTl.diagnostics[0]?.path).toBe("payments[0].to");
    }

    // 4. Missing non-issuer sender trustline -> structured PLAN_MISSING_DEPENDENCY.
    const missingSenderTl = buildExecutionPlan(
      validateAndResolveManifest({
        version: 1,
        network: "quickstart",
        accounts: [
          { alias: "issuer", source: "external", publicKey: TEST_PK_A },
          { alias: "holder-a", source: "external", publicKey: TEST_PK_B },
          { alias: "holder-b", source: "external", publicKey: pkC },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        trustlines: [{ account: "holder-b", asset: "usdc" }],
        payments: [{ from: "holder-a", to: "holder-b", asset: "usdc", amount: "10" }],
      }),
    );
    expect(missingSenderTl.ok).toBe(false);
    if (!missingSenderTl.ok) {
      expect(missingSenderTl.diagnostics[0]?.code).toBe("PLAN_MISSING_DEPENDENCY");
      expect(missingSenderTl.diagnostics[0]?.path).toBe("payments[0].from");
    }

    // 5. Trustline with limit "0" (deletion) does NOT satisfy payment trustline prerequisite.
    const deletedTrustline = buildExecutionPlan(
      validateAndResolveManifest({
        version: 1,
        network: "quickstart",
        accounts: [
          { alias: "issuer", source: "external", publicKey: TEST_PK_A },
          { alias: "holder", source: "external", publicKey: TEST_PK_B },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        trustlines: [{ account: "holder", asset: "usdc", limit: "0" }],
        payments: [{ from: "issuer", to: "holder", asset: "usdc", amount: "10" }],
      }),
    );
    expect(deletedTrustline.ok).toBe(false);
    if (!deletedTrustline.ok) {
      expect(deletedTrustline.diagnostics[0]?.code).toBe("PLAN_MISSING_DEPENDENCY");
      expect(deletedTrustline.diagnostics[0]?.path).toBe("payments[0].to");
    }
  });

  it("keeps disconnected mixed-declaration subgraphs byte-identical across repeated planning", () => {
    const manifest = {
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "zeta", source: "external", publicKey: TEST_PK_A },
        { alias: "alpha", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "alpha" }],
      sacs: [
        { asset: "native", source: "zeta" },
        { asset: "usdc", source: "alpha" },
      ],
    };
    const first = validateAndBuildExecutionPlan(manifest);
    const second = validateAndBuildExecutionPlan(manifest);
    const projection = (plan: typeof first) =>
      JSON.stringify(plan.steps.map(({ id, wave, dependsOn }) => ({ id, wave, dependsOn })));
    expect(projection(first)).toBe(projection(second));
    expect(first.steps.map((step) => step.id)).toEqual([
      accountNodeId("zeta"),
      accountNodeId("alpha"),
      assetNodeId("usdc"),
      sacNodeId(0),
      sacNodeId(1),
    ]);
  });

  it("does not let a zero-limit trustline satisfy either non-issuer payment prerequisite", () => {
    const recipientPk = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: "zero-limit-recipient",
    }).publicKey;
    const base = {
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_A },
        { alias: "sender", source: "external", publicKey: TEST_PK_B },
        { alias: "recipient", source: "external", publicKey: recipientPk },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
    };
    const senderDeleted = buildExecutionPlan(validateAndResolveManifest({
      ...base,
      trustlines: [
        { account: "sender", asset: "usdc", limit: "0" },
        { account: "recipient", asset: "usdc", limit: "100" },
      ],
      payments: [{ from: "sender", to: "recipient", asset: "usdc", amount: "1" }],
    }));
    expect(senderDeleted.ok).toBe(false);
    if (!senderDeleted.ok) {
      expect(senderDeleted.diagnostics.some((d) =>
        d.code === "PLAN_MISSING_DEPENDENCY" && d.path === "payments[0].from",
      )).toBe(true);
    }
    const recipientDeleted = buildExecutionPlan(validateAndResolveManifest({
      ...base,
      trustlines: [
        { account: "sender", asset: "usdc", limit: "100" },
        { account: "recipient", asset: "usdc", limit: "0" },
      ],
      payments: [{ from: "sender", to: "recipient", asset: "usdc", amount: "1" }],
    }));
    expect(recipientDeleted.ok).toBe(false);
    if (!recipientDeleted.ok) {
      expect(recipientDeleted.diagnostics.some((d) =>
        d.code === "PLAN_MISSING_DEPENDENCY" && d.path === "payments[0].to",
      )).toBe(true);
    }
    const issuerPayment = validateAndBuildExecutionPlan({
      ...base,
      trustlines: [{ account: "recipient", asset: "usdc", limit: "100" }],
      payments: [{ from: "issuer", to: "recipient", asset: "usdc", amount: "1" }],
    });
    expect(issuerPayment.stepById[paymentNodeId(0)]?.dependsOn).toContain(
      trustlineNodeId(0),
    );
  });

  it("orders native and issued SAC declarations before payments with explicit dependencies", () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_A },
        { alias: "holder", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      sacs: [
        { asset: "native", source: "holder" },
        { asset: "usdc", source: "holder" },
      ],
      trustlines: [{ account: "holder", asset: "usdc", limit: "100" }],
      payments: [{ from: "issuer", to: "holder", asset: "usdc", amount: "1" }],
    });
    const nativeSac = plan.stepById[sacNodeId(0)];
    const issuedSac = plan.stepById[sacNodeId(1)];
    const payment = plan.stepById[paymentNodeId(0)];
    expect(nativeSac?.kind).toBe("sac");
    expect(issuedSac?.kind).toBe("sac");
    expect(nativeSac?.dependsOn).toContain(accountNodeId("holder"));
    expect(issuedSac?.dependsOn).toContain(accountNodeId("holder"));
    expect(issuedSac?.dependsOn).toContain(assetNodeId("usdc"));
    expect(nativeSac?.wave).toBe(1);
    expect(issuedSac?.wave).toBe(2);
    expect(payment?.kind).toBe("payment");
    expect(plan.steps.findIndex((step) => step.id === sacNodeId(0))).toBeLessThan(
      plan.steps.findIndex((step) => step.id === paymentNodeId(0)),
    );
    expect(plan.steps.findIndex((step) => step.id === sacNodeId(1))).toBeLessThan(
      plan.steps.findIndex((step) => step.id === paymentNodeId(0)),
    );
  });

});
