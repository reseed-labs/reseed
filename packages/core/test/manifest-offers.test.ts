import { describe, expect, it } from "vitest";
import {
  buildExecutionPlan,
  parseManifestSchema,
  resolveManifestReferences,
  validateAndBuildExecutionPlan,
  validateAndResolveManifest,
  validateManifestSchema,
} from "../src/index.js";

const base = {
  version: 2,
  network: "quickstart",
  seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "issuer", source: "derived" }],
  assets: [{ alias: "sale", code: "SALE", issuer: "issuer" }],
};
const common = {
  seller: "issuer",
  selling: "sale",
  buying: "native",
  price: { numerator: "2147483647", denominator: "3" },
};
const sell = { ...common, alias: "sell", type: "manageSellOffer", offerId: "0", amount: "1" };
const buy = { ...common, alias: "buy", type: "manageBuyOffer", offerId: "9223372036854775807", buyAmount: "0" };
const passive = { ...common, alias: "passive", type: "createPassiveSellOffer", amount: "0.0000001" };

describe("manifest v2 offer declarations", () => {
  it("keeps v1 closed and preserves the plan on explicit migration", () => {
    const v1 = { ...base, version: 1 };
    expect(parseManifestSchema(v1)).not.toHaveProperty("offers");
    expect(validateManifestSchema({ ...v1, offers: [] })).toMatchObject({
      ok: false, diagnostics: [{ code: "UNKNOWN_FIELD", path: "offers" }],
    });
    expect(parseManifestSchema(base)).toMatchObject({ version: 2, offers: [] });
    const v1Plan = validateAndBuildExecutionPlan(v1);
    for (const input of [base, { ...base, offers: [] }]) {
      expect(validateAndBuildExecutionPlan(input)).toEqual({
        ...v1Plan, manifest: { ...v1Plan.manifest, version: 2, offers: [] },
      });
    }
  });

  it("resolves exact amounts, prices, IDs and asset directions in declaration order", () => {
    const offers = [buy, sell, passive, { ...sell, alias: "second-sale" }];
    const resolved = validateAndResolveManifest({ ...base, offers });
    expect(resolved.manifest.offers).toEqual(offers);
    expect(resolved.offers).toEqual(offers.map((offer, index) => ({
      ...offer, index, resolvedSelling: { kind: "issued", asset: resolved.assets[0] },
      resolvedBuying: { kind: "native" },
    })));
  });

  it("preserves an unreduced buy ratio and exact amount with native selling", () => {
    const offer = {
      ...buy, selling: "native", buying: "sale", offerId: "0",
      buyAmount: "922337203685.4775807", price: { numerator: "6", denominator: "4" },
    };
    const resolved = validateAndResolveManifest({ ...base, offers: [offer] });
    expect(resolved.offers).toEqual([{
      ...offer, index: 0, resolvedSelling: { kind: "native" },
      resolvedBuying: { kind: "issued", asset: resolved.assets[0] },
    }]);
  });

  it.each([
    ["offers", null],
    ["offers[0]", [null]],
    ["offers[0]", [[]]],
  ] as const)("rejects malformed %s (%#)", (path, offers) => {
    expect(validateManifestSchema({ ...base, offers })).toMatchObject({
      ok: false, diagnostics: [{ code: "INVALID_TYPE", path }],
    });
  });

  it.each([
    ["alias", "MISSING_REQUIRED_FIELD", { ...sell, alias: undefined }],
    ["seller", "INVALID_ALIAS", { ...sell, seller: "native" }],
    ["type", "INVALID_ENUM", { ...sell, type: "sell" }],
    ["offerId", "MISSING_REQUIRED_FIELD", { ...sell, offerId: undefined }],
    ["offerId", "INVALID_TYPE", { ...sell, offerId: 1 }],
    ["offerId", "INVALID_OFFER", { ...sell, offerId: "01" }],
    ["offerId", "INVALID_OFFER", { ...sell, offerId: "9223372036854775808" }],
    ["offerId", "INVALID_OFFER", { ...sell, offerId: "-1" }],
    ["buying", "INVALID_OFFER", { ...sell, buying: "sale" }],
    ["buying", "INVALID_OFFER", { ...sell, selling: "native" }],
    ["price", "INVALID_TYPE", { ...sell, price: "0.5" }],
    ["price.numerator", "INVALID_TYPE", { ...sell, price: { numerator: 1, denominator: "2" } }],
    ["price.numerator", "INVALID_OFFER", { ...sell, price: { numerator: "2147483648", denominator: "1" } }],
    ["price.denominator", "INVALID_OFFER", { ...sell, price: { numerator: "1", denominator: "0" } }],
    ["price.denominator", "INVALID_OFFER", { ...sell, price: { numerator: "1", denominator: "01" } }],
    ["price.extra", "UNKNOWN_FIELD", { ...sell, price: { ...common.price, extra: "1" } }],
    ["amount", "INVALID_AMOUNT", { ...sell, amount: "0.0000000" }],
    ["amount", "INVALID_AMOUNT", { ...sell, amount: "922337203685.4775808" }],
    ["buyAmount", "UNKNOWN_FIELD", { ...sell, buyAmount: "1" }],
    ["offerId", "UNKNOWN_FIELD", { ...passive, offerId: "0" }],
    ["amount", "INVALID_AMOUNT", { ...passive, amount: "0" }],
    ["amount", "UNKNOWN_FIELD", { ...buy, amount: "1" }],
    ["buyAmount", "INVALID_AMOUNT", { ...buy, offerId: "0" }],
    ["buyAmount", "MISSING_REQUIRED_FIELD", { ...buy, buyAmount: undefined }],
  ] as const)("rejects invalid %s (%#)", (field, code, offer) => {
    expect(validateManifestSchema({ ...base, offers: [offer] })).toMatchObject({
      ok: false, diagnostics: [{ code, path: `offers[0].${field}` }],
    });
  });

  it("permits positive-ID updates and cancellation without treating the ID as evidence", () => {
    const offers = [{ ...sell, offerId: "42", amount: "0" }, { ...buy, buyAmount: "5" }];
    const resolved = validateAndResolveManifest({ ...base, offers });
    expect(resolved.manifest.offers).toEqual(offers);
    const result = buildExecutionPlan({ ...resolved, offers: [] });
    if (!result.ok) throw new Error("Expected a plan.");
    expect(result.plan.stepById["offer:sell"]).toMatchObject({ kind: "offer", offer: { offerId: "42" } });
  });

  it.each([
    [{ ...sell, seller: "sale" }, "WRONG_RESOURCE_TYPE", "seller"],
    [{ ...sell, buying: "ghost" }, "MISSING_REFERENCE", "buying"],
    [{ ...sell, selling: "issuer" }, "WRONG_RESOURCE_TYPE", "selling"],
    [{ ...sell, alias: "issuer" }, "DUPLICATE_ALIAS", "alias"],
  ] as const)("rejects invalid references for case %#", (offer, code, field) => {
    const result = resolveManifestReferences(parseManifestSchema({ ...base, offers: [offer] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code, path: `offers[0].${field}` }),
    );
  });

  it("rejects two changes targeting the same standing offer even across kinds", () => {
    const manifest = parseManifestSchema({ ...base, offers: [buy, { ...sell, offerId: buy.offerId }] });
    expect(resolveManifestReferences(manifest)).toMatchObject({
      ok: false, diagnostics: [{ code: "DUPLICATE_OFFER_TARGET", path: "offers[1].offerId" }],
    });
  });

  it("distinguishes targets by seller and by the full ID beyond safe JS integers", () => {
    const offers = [
      buy,
      { ...buy, alias: "another-seller", seller: "other" },
      { ...buy, alias: "adjacent-id", offerId: "9223372036854775806" },
    ];
    const accounts = [...base.accounts, { alias: "other", source: "derived" }];
    expect(validateAndResolveManifest({ ...base, accounts, offers }).offers).toHaveLength(3);
  });

  it.each([buy, sell, passive])("plans a single $type without dropping its intent", (offer) => {
    const plan = validateAndBuildExecutionPlan({ ...base, offers: [offer] });
    const step = plan.stepById[`offer:${offer.alias}`];
    expect(step).toMatchObject({
      id: `offer:${offer.alias}`, kind: "offer", dependsOn: ["account:issuer", "asset:sale"],
    });
    if (step?.kind !== "offer") throw new Error("Expected an offer step.");
    expect(step.offer).toMatchObject(offer);
  });

  it("requires active seller trustlines for issued assets", () => {
    const accounts = [...base.accounts, { alias: "trader", source: "derived" }];
    const input = { ...base, accounts, offers: [{ ...sell, seller: "trader" }] };
    expect(buildExecutionPlan(validateAndResolveManifest(input))).toMatchObject({
      ok: false, diagnostics: [{ code: "PLAN_MISSING_DEPENDENCY", path: "offers[0].selling" }],
    });
    const plan = validateAndBuildExecutionPlan({
      ...input, trustlines: [{ account: "trader", asset: "sale" }],
    });
    expect(plan.stepById["offer:sell"]).toMatchObject({
      dependsOn: ["account:trader", "asset:sale", "trustline:0"],
    });
  });

  it("keeps mainnet refusal and rejects unknown future versions with offers", () => {
    for (const [change, code] of [[{ network: "mainnet" }, "MAINNET_REFUSED"], [{ version: 3 }, "UNSUPPORTED_VERSION"]] as const) {
      const result = validateManifestSchema({ ...base, ...change, offers: [sell] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.diagnostics.map((d) => d.code)).toContain(code);
    }
  });
});
