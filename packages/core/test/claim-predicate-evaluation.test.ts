import { describe, expect, it } from "vitest";
import { evaluateClaimPredicate } from "../src/reconciler.js";

describe("claim predicate evaluation", () => {
  it("uses strict ledger close time boundaries", () => {
    const predicate = { type: "beforeAbsoluteTime", timeSeconds: "100" } as const;
    expect(evaluateClaimPredicate(predicate, "99")).toBe(true);
    expect(evaluateClaimPredicate(predicate, "100")).toBe(false);
    expect(evaluateClaimPredicate(predicate, undefined)).toBeUndefined();
    expect(evaluateClaimPredicate(predicate, "invalid")).toBeUndefined();
  });

  it("propagates unknown values through nested predicates conservatively", () => {
    const relative = { type: "beforeRelativeTime", seconds: "10" } as const;
    expect(evaluateClaimPredicate(relative, "100")).toBeUndefined();
    expect(evaluateClaimPredicate({ type: "or", predicates: [{ type: "unconditional" }, relative] }, "100")).toBe(true);
    expect(evaluateClaimPredicate({ type: "and", predicates: [
      { type: "not", predicate: { type: "unconditional" } }, relative,
    ] }, "100")).toBe(false);
  });
});
