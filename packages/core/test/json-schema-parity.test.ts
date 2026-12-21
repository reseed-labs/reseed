import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SUPPORTED_NETWORKS, parseStellarAmountString } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import { RESEED_MANIFEST_VERSION, validateManifestSchema } from "../src/index.js";

const ROOT = resolve(import.meta.dirname, "../../..");

// Synthetic format-valid Ed25519 public key (StrKey dummy, never funded).
const DUMMY_PUBLIC_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

type Obj = Record<string, unknown>;

function asObj(value: unknown): Obj {
  expect(typeof value).toBe("object");
  expect(value).not.toBeNull();
  expect(Array.isArray(value)).toBe(false);
  return value as Obj;
}

function asArray(value: unknown): unknown[] {
  expect(Array.isArray(value)).toBe(true);
  return value as unknown[];
}

function loadJson(relativePath: string): Obj {
  return JSON.parse(readFileSync(resolve(ROOT, relativePath), "utf8")) as Obj;
}

const schema = loadJson("schemas/reseed.manifest.v1.schema.json");
const schemaV2 = loadJson("schemas/reseed.manifest.v2.schema.json");
const defs = asObj(schema["$defs"]);
const rootProperties = asObj(schema["properties"]);

function collectPropertyObjects(value: unknown, found: Obj[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectPropertyObjects(item, found);
    }
    return;
  }
  if (typeof value !== "object" || value === null) {
    return;
  }
  const record = value as Obj;
  if (Object.prototype.hasOwnProperty.call(record, "properties")) {
    found.push(record);
  }
  for (const nested of Object.values(record)) {
    collectPropertyObjects(nested, found);
  }
}

function baseManifest(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [{ alias: "admin", source: "external", publicKey: DUMMY_PUBLIC_KEY }],
    ...overrides,
  };
}

function expectRuntimeReject(manifest: unknown, expectedCode: string): void {
  const result = validateManifestSchema(manifest);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics.some((d) => d.code === expectedCode)).toBe(true);
  }
}

describe("published JSON Schema structure", () => {
  it("targets Draft 2020-12 with a strict root object", () => {
    expect(String(schema["$schema"])).toContain("draft/2020-12");
    expect(schema["type"]).toBe("object");
    expect(asArray(schema["required"])).toEqual(
      expect.arrayContaining(["version", "network", "accounts"]),
    );
    expect(schema["additionalProperties"]).toBe(false);
  });

  it("pins version and the exact supported network enum", () => {
    expect(asObj(rootProperties["version"])["const"]).toBe(1);
    const networks = asArray(asObj(rootProperties["network"])["enum"]);
    expect(networks).toEqual([...SUPPORTED_NETWORKS]);
    for (const entry of networks) {
      const normalized = String(entry).toLowerCase();
      expect(normalized).not.toBe("mainnet");
      expect(normalized).not.toBe("pubnet");
      expect(normalized).not.toBe("public");
    }
  });

  it("forbids additional properties in every object schema", () => {
    const propertyObjects: Obj[] = [];
    collectPropertyObjects(schema, propertyObjects);
    expect(propertyObjects.length).toBeGreaterThan(10);
    for (const record of propertyObjects) {
      expect(record["additionalProperties"]).toBe(false);
    }
  });

  it("pins alias, seed, and key patterns to the runtime contract", () => {
    const alias = asObj(defs["alias"]);
    expect(alias["pattern"]).toBe("^[a-z][a-z0-9-]{0,63}$");
    expect(asObj(alias["not"])["const"]).toBe("native");

    const seedVariants = asArray(asObj(rootProperties["seed"])["oneOf"]);
    expect(seedVariants).toHaveLength(2);
    let envPattern: unknown;
    for (const variant of seedVariants) {
      const variantObj = asObj(variant);
      const variantProps = asObj(variantObj["properties"]);
      expect(asObj(variantProps["testOnly"])["const"]).toBe(true);
      if ("envVar" in variantProps) {
        envPattern = asObj(variantProps["envVar"])["pattern"];
      }
    }
    expect(envPattern).toBe("^[A-Z][A-Z0-9_]{0,63}$");

    expect(asObj(defs["publicKey"])["pattern"]).toBe("^G[A-Z2-7]{55}$");
    expect(asObj(defs["hashHex"])["pattern"]).toBe("^[0-9a-fA-F]{64}$");
    const payload = asObj(defs["signedPayloadKey"]);
    expect(payload["pattern"]).toBe("^P[A-Z2-7]+$");
    expect(payload["minLength"]).toBe(69);
    expect(payload["maxLength"]).toBe(170);
  });

  it("keeps amount patterns in parity with parseStellarAmountString", () => {
    const positive = new RegExp(String(asObj(defs["amountPositive"])["pattern"]));
    const nonNegative = new RegExp(String(asObj(defs["amountNonNegative"])["pattern"]));
    const label = "parity.amount";

    for (const accepted of ["10.5000000", "0.0000001", "1", "007.5", "922337203685.4775807"]) {
      expect(positive.test(accepted), accepted).toBe(true);
      expect(() => parseStellarAmountString(accepted, { allowZero: false, label })).not.toThrow();
    }
    for (const rejected of ["0", "0.0000000", "-1", "1.12345678", "1e3", ".5", "5.", "", "abc"]) {
      expect(positive.test(rejected), rejected).toBe(false);
      expect(() => parseStellarAmountString(rejected, { allowZero: false, label })).toThrow();
    }

    for (const accepted of ["0", "0.0000000", "42"]) {
      expect(nonNegative.test(accepted), accepted).toBe(true);
      expect(() => parseStellarAmountString(accepted, { allowZero: true, label })).not.toThrow();
    }
    for (const rejected of ["-5", "1.12345678", ""]) {
      expect(nonNegative.test(rejected), rejected).toBe(false);
      expect(() => parseStellarAmountString(rejected, { allowZero: true, label })).toThrow();
    }
  });
});

describe("manifest v2 JSON Schema", () => {
  it("keeps the v1 root closed and reuses each shared definition offline", () => {
    const properties = asObj(schemaV2["properties"]);
    expect(RESEED_MANIFEST_VERSION).toBe(2);
    expect(schemaV2["$schema"]).toBe(schema["$schema"]);
    expect(schemaV2["required"]).toEqual(schema["required"]);
    expect(schemaV2["additionalProperties"]).toBe(false);
    expect(rootProperties).not.toHaveProperty("offers");
    expect(Object.keys(properties).sort()).toEqual([...Object.keys(rootProperties), "offers", "clawbacks", "sponsorships", "sponsorshipRevocations", "liquidityPools", "poolShareTrustlines", "poolOperations"].sort());
    expect(properties["version"]).toEqual({ const: RESEED_MANIFEST_VERSION });
    for (const key of Object.keys(rootProperties)) {
      if (key === "version" || key === "accounts") continue;
      expect(properties[key]).toEqual({ $ref: `reseed.manifest.v1.schema.json#/properties/${key}` });
    }
    expect(properties["accounts"]).toMatchObject({ type: "array", minItems: 1,
      items: { oneOf: [{ $ref: "#/$defs/derivedAccount" }, { $ref: "#/$defs/externalAccount" }] } });
    expect(properties["offers"]).toMatchObject({ type: "array", items: { $ref: "#/$defs/offer" } });
    expect(validateManifestSchema(loadJson("examples/manifests/valid-offers.json")).ok).toBe(true);
  });

  it("requires exact price strings and a strict set of fields for each offer kind", () => {
    const definitions = asObj(schemaV2["$defs"]);
    const priceRef = { $ref: "#/$defs/priceComponent" };
    expect(definitions["price"]).toMatchObject({
      type: "object",
      required: ["numerator", "denominator"],
      additionalProperties: false,
      properties: { numerator: priceRef, denominator: priceRef },
    });
    const id = new RegExp(String(asObj(definitions["offerId"])["pattern"]));
    const price = new RegExp(String(asObj(definitions["priceComponent"])["pattern"]));
    expect(id.test("0")).toBe(true);
    expect(id.test("9223372036854775807")).toBe(true);
    expect(price.test("0")).toBe(false);
    expect(price.test("2147483647")).toBe(true);
    for (const value of ["01", "-1", "0.5", "1e4", "1".repeat(20)]) {
      expect(id.test(value)).toBe(false);
      expect(price.test(value)).toBe(false);
    }

    const variants = asArray(asObj(definitions["offer"])["oneOf"]).map(asObj);
    const fields = ["alias", "type", "seller", "selling", "buying", "price"];
    const types = ["manageBuyOffer", "manageSellOffer", "createPassiveSellOffer"];
    expect(variants.map((v) => asObj(asObj(v["properties"])["type"])["const"])).toEqual(types);
    for (const variant of variants) {
      const props = asObj(variant["properties"]);
      const type = asObj(props["type"])["const"];
      const key = type === "manageBuyOffer" ? "buyAmount" : "amount";
      const passive = type === "createPassiveSellOffer";
      const keys = [...fields, ...(passive ? [] : ["offerId"]), key].sort();
      expect(variant["additionalProperties"]).toBe(false);
      expect(Object.keys(props).sort()).toEqual(keys);
      expect([...asArray(variant["required"])].sort()).toEqual(keys);
      const positive = { $ref: "reseed.manifest.v1.schema.json#/$defs/amountPositive" };
      if (passive) {
        expect(props[key]).toEqual(positive);
      } else {
        expect(props["offerId"]).toEqual({ $ref: "#/$defs/offerId" });
        expect(props[key]).toEqual({ $ref: "reseed.manifest.v1.schema.json#/$defs/amountNonNegative" });
        expect(variant["if"]).toEqual({ properties: { offerId: { const: "0" } } });
        expect(variant["then"]).toEqual({ properties: { [key]: positive } });
      }
    }
  });
});

describe("valid-full example parity", () => {
  it("passes runtime schema validation and demonstrates every section", () => {
    const example = loadJson("examples/manifests/valid-full.json");
    const result = validateManifestSchema(example);
    expect(result.ok).toBe(true);

    expect(asObj(example["seed"])["mode"]).toBe("env");
    const accounts = asArray(example["accounts"]).map((account) => asObj(account));
    expect(new Set(accounts.map((account) => account["source"]))).toEqual(
      new Set(["derived", "external"]),
    );
    const fundingMethods = new Set(
      accounts.flatMap((account) => {
        const funding = account["funding"];
        return typeof funding === "object" && funding !== null
          ? [String(asObj(funding)["method"])]
          : [];
      }),
    );
    expect(fundingMethods).toEqual(new Set(["friendbot", "createAccount"]));
    expect(accounts.some((account) => "options" in account)).toBe(true);
    for (const section of ["assets", "trustlines", "payments", "sacs"]) {
      expect(asArray(example[section]).length, section).toBeGreaterThan(0);
    }
  });
});

describe("invalid-manifest parity between schema and runtime", () => {
  it("rejects mainnet at runtime and structurally in the enum", () => {
    expectRuntimeReject(baseManifest({ network: "mainnet" }), "MAINNET_REFUSED");
    expectRuntimeReject(baseManifest({ network: "pubnet" }), "MAINNET_REFUSED");
    const networks = asArray(asObj(rootProperties["network"])["enum"]).map(String);
    expect(networks.some((n) => n.toLowerCase() === "mainnet")).toBe(false);
  });

  it("rejects unsupported versions in both", () => {
    expectRuntimeReject(baseManifest({ version: 3 }), "UNSUPPORTED_VERSION");
    expect(asObj(rootProperties["version"])["const"]).toBe(1);
  });

  it("rejects the reserved native alias in both", () => {
    expectRuntimeReject(
      baseManifest({
        assets: [{ alias: "native", code: "USDC", issuer: "admin" }],
      }),
      "INVALID_ALIAS",
    );
    expect(asObj(asObj(defs["alias"])["not"])["const"]).toBe("native");
  });

  it("rejects unknown top-level fields in both", () => {
    expectRuntimeReject(baseManifest({ customWasmContracts: [] }), "UNKNOWN_FIELD");
    expect(schema["additionalProperties"]).toBe(false);
  });

  it("rejects non-test-only seeds in both", () => {
    expectRuntimeReject(
      baseManifest({
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: false },
      }),
      "INVALID_SEED_CONFIG",
    );
    const seedVariants = asArray(asObj(rootProperties["seed"])["oneOf"]);
    for (const variant of seedVariants) {
      expect(asObj(asObj(asObj(variant)["properties"])["testOnly"])["const"]).toBe(true);
    }
  });

  it("rejects zero payment amounts in both", () => {
    expectRuntimeReject(
      baseManifest({
        payments: [{ from: "admin", to: "admin", asset: "native", amount: "0" }],
      }),
      "INVALID_AMOUNT",
    );
    const positive = new RegExp(String(asObj(defs["amountPositive"])["pattern"]));
    expect(positive.test("0")).toBe(false);
  });

  it("rejects native trustline assets in both", () => {
    expectRuntimeReject(
      baseManifest({
        trustlines: [{ account: "admin", asset: "native" }],
      }),
      "INVALID_ENUM",
    );
    const trustlineAsset = asObj(asObj(defs["trustline"])["properties"]);
    const assetSchema = asObj(trustlineAsset["asset"]);
    const allOf = asArray(assetSchema["allOf"]);
    expect(
      allOf.some((part) => {
        const notValue = asObj(part)["not"];
        return (
          typeof notValue === "object" &&
          notValue !== null &&
          (notValue as Obj)["const"] === "native"
        );
      }),
    ).toBe(true);
  });

  it("pins the dataEntry definition and runtime parity for data entries", () => {
    expect(rootProperties["dataEntries"]).toBeDefined();
    const dataEntry = asObj(defs["dataEntry"]);
    expect(asArray(dataEntry["required"])).toEqual(["account", "name", "value"]);
    expect(dataEntry["additionalProperties"]).toBe(false);

    const properties = asObj(dataEntry["properties"]);
    const nameSchema = asObj(properties["name"]);
    expect(nameSchema["minLength"]).toBe(1);
    expect(nameSchema["maxLength"]).toBe(64);

    const valueSchema = asObj(properties["value"]);
    const anyOf = asArray(valueSchema["anyOf"]);
    expect(anyOf.some((part) => asObj(part)["type"] === "null")).toBe(true);

    expect(
      validateManifestSchema(
        baseManifest({
          dataEntries: [
            { account: "admin", name: "config", value: "on" },
            { account: "admin", name: "old", value: null },
          ],
        }),
      ).ok,
    ).toBe(true);
    expectRuntimeReject(
      baseManifest({ dataEntries: [{ account: "admin", name: "a".repeat(65), value: "x" }] }),
      "INVALID_DATA_ENTRY",
    );
  });

  it("pins claimable balance/claim definitions and runtime parity", () => {
    expect(rootProperties["claimableBalances"]).toBeDefined();
    expect(rootProperties["claimableClaims"]).toBeDefined();

    const balance = asObj(defs["claimableBalance"]);
    expect(asArray(balance["required"])).toEqual(["asset", "amount", "claimants"]);
    expect(balance["additionalProperties"]).toBe(false);
    const balanceProps = asObj(balance["properties"]);
    const claimantsSchema = asObj(balanceProps["claimants"]);
    expect(claimantsSchema["minItems"]).toBe(1);
    expect(claimantsSchema["maxItems"]).toBe(10);
    expect(asObj(claimantsSchema["items"])["$ref"]).toBe("#/$defs/claimant");

    const claimant = asObj(defs["claimant"]);
    expect(asArray(claimant["required"])).toEqual(["destination", "predicate"]);
    expect(claimant["additionalProperties"]).toBe(false);

    const predicateVariants = asArray(asObj(defs["claimPredicate"])["oneOf"]);
    expect(predicateVariants).toHaveLength(6);
    const variantTypes = predicateVariants.map(
      (variant) => String(asObj(asObj(asObj(variant)["properties"])["type"])["const"]),
    );
    expect(variantTypes).toEqual([
      "unconditional",
      "beforeAbsoluteTime",
      "beforeRelativeTime",
      "and",
      "or",
      "not",
    ]);
    for (const variant of predicateVariants) {
      expect(asObj(variant)["additionalProperties"]).toBe(false);
    }
    const andVariant = asObj(predicateVariants[3]);
    const andPredicates = asObj(asObj(andVariant["properties"])["predicates"]);
    expect(andPredicates["minItems"]).toBe(1);
    expect(asObj(andPredicates["items"])["$ref"]).toBe("#/$defs/claimPredicate");
    const notVariant = asObj(predicateVariants[5]);
    expect(asObj(asObj(notVariant["properties"])["predicate"])["$ref"]).toBe(
      "#/$defs/claimPredicate",
    );

    expect(asObj(defs["uint64Decimal"])["pattern"]).toBe("^[0-9]+$");
    expect(asObj(defs["claimableBalanceId"])["pattern"]).toBe("^00000000[0-9a-fA-F]{64}$");

    const claim = asObj(defs["claimableClaim"]);
    expect(asArray(claim["required"])).toEqual(["claimant", "balance"]);
    expect(claim["additionalProperties"]).toBe(false);

    const claimantEntry = {
      destination: "admin",
      predicate: {
        type: "and",
        predicates: [
          { type: "unconditional" },
          { type: "beforeRelativeTime", seconds: "60" },
        ],
      },
    };
    expect(
      validateManifestSchema(
        baseManifest({
          claimableBalances: [{ alias: "escrow", asset: "native", amount: "1", claimants: [claimantEntry] }],
          claimableClaims: [
            { claimant: "admin", balance: "escrow" },
            { claimant: "admin", balance: `00000000${"ab".repeat(32)}` },
          ],
        }),
      ).ok,
    ).toBe(true);
    expectRuntimeReject(
      baseManifest({
        claimableBalances: [
          {
            asset: "native",
            amount: "1",
            claimants: Array.from({ length: 11 }, () => claimantEntry),
          },
        ],
      }),
      "INVALID_CLAIMABLE_BALANCE",
    );
    expectRuntimeReject(
      baseManifest({
        claimableClaims: [{ claimant: "admin", balance: `00000001${"ab".repeat(32)}` }],
      }),
      "INVALID_CLAIMABLE_BALANCE",
    );
  });

  it("pins bumpSequence and trustlineFlagChange definitions and runtime parity", () => {
    expect(rootProperties["bumpSequences"]).toBeDefined();
    expect(rootProperties["trustlineFlags"]).toBeDefined();

    const bump = asObj(defs["bumpSequence"]);
    expect(asArray(bump["required"])).toEqual(["account", "bumpTo"]);
    expect(bump["additionalProperties"]).toBe(false);
    expect(asObj(asObj(bump["properties"])["bumpTo"])["pattern"]).toBe("^[0-9]+$");

    const change = asObj(defs["trustlineFlagChange"]);
    expect(asArray(change["required"])).toEqual(["issuer", "trustor", "asset", "flags"]);
    expect(change["additionalProperties"]).toBe(false);
    const flagsSchema = asObj(asObj(change["properties"])["flags"]);
    expect(flagsSchema["additionalProperties"]).toBe(false);
    expect(flagsSchema["minProperties"]).toBe(1);
    expect(Object.keys(asObj(flagsSchema["properties"])).sort()).toEqual([
      "authorized",
      "authorizedToMaintainLiabilities",
      "clawbackEnabled",
    ]);

    expect(
      validateManifestSchema(
        baseManifest({
          bumpSequences: [{ account: "admin", bumpTo: "9223372036854775807" }],
          trustlineFlags: [
            {
              issuer: "admin",
              trustor: "admin",
              asset: "usdc",
              flags: { authorized: true },
            },
          ],
          assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
        }),
      ).ok,
    ).toBe(true);
    expectRuntimeReject(
      baseManifest({ bumpSequences: [{ account: "admin", bumpTo: "9223372036854775808" }] }),
      "INVALID_BUMP_SEQUENCE",
    );
    expectRuntimeReject(
      baseManifest({
        assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
        trustlineFlags: [
          {
            issuer: "admin",
            trustor: "admin",
            asset: "usdc",
            flags: { authorized: true, authorizedToMaintainLiabilities: true },
          },
        ],
      }),
      "INVALID_TRUSTLINE_FLAGS",
    );
  });

  it("pins the pathPayment definition and runtime parity", () => {
    expect(rootProperties["pathPayments"]).toBeDefined();
    const variants = asArray(asObj(defs["pathPayment"])["oneOf"]);
    expect(variants).toHaveLength(2);
    const types = variants.map((variant) =>
      String(asObj(asObj(asObj(variant)["properties"])["type"])["const"]),
    );
    expect(types).toEqual(["strictSend", "strictReceive"]);
    for (const variant of variants) {
      expect(asObj(variant)["additionalProperties"]).toBe(false);
    }
    const pathAssets = asObj(defs["pathAssets"]);
    expect(pathAssets["maxItems"]).toBe(5);

    expect(
      validateManifestSchema(
        baseManifest({
          pathPayments: [
            {
              type: "strictSend",
              from: "admin",
              to: "admin",
              sendAsset: "native",
              sendAmount: "10",
              destAsset: "native",
              destMin: "1",
            },
          ],
        }),
      ).ok,
    ).toBe(true);
    expectRuntimeReject(
      baseManifest({
        pathPayments: [
          {
            type: "strictSend",
            from: "admin",
            to: "admin",
            sendAsset: "native",
            sendAmount: "10",
            destAsset: "native",
            destMin: "1",
            path: Array.from({ length: 6 }, () => "native"),
          },
        ],
      }),
      "INVALID_PATH_PAYMENT",
    );
  });
});
