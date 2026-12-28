import type { ManifestAccount, ManifestAccountOptions, ReseedManifest } from "@reseed-labs/core";

type FixtureResources = Pick<ReseedManifest, "accounts"> &
  Partial<Pick<ReseedManifest, "assets" | "trustlines" | "payments" | "pathPayments" | "trustlineFlags" | "dataEntries">>;

function funded(alias: string, options?: ManifestAccountOptions): ManifestAccount {
  return { alias, source: "derived", funding: { method: "friendbot" }, ...(options ? { options } : {}) };
}

const asset = { alias: "fixture", code: "RST", issuer: "issuer" };
const trustline = { account: "holder", asset: "fixture", limit: "1000" };
const twoAccounts = [funded("issuer"), funded("holder")];
const issuedAsset = { accounts: twoAccounts, assets: [asset], trustlines: [trustline] };

const templates = {
  account: { accounts: [funded("alice")] },
  trustline: issuedAsset,
  payment: {
    accounts: twoAccounts,
    payments: [{ alias: "transfer", from: "issuer", to: "holder", asset: "native", amount: "1" }],
  },
  "authorized-asset": {
    ...issuedAsset,
    accounts: [funded("issuer", { setFlags: ["required"] }), funded("holder")],
    trustlineFlags: [{ issuer: "issuer", trustor: "holder", asset: "fixture", flags: { authorized: true } }],
  },
  "insufficient-limit": {
    ...issuedAsset,
    trustlines: [{ ...trustline, limit: "1" }],
    payments: [{ alias: "over-limit", from: "issuer", to: "holder", asset: "fixture", amount: "2" }],
  },
  "missing-account": { accounts: [{ alias: "absent", source: "derived" }] },
  "signer-change": {
    accounts: [funded("issuer", { signers: [{ type: "account", alias: "holder", weight: 1 }] }), funded("holder")],
  },
  "path-payment": {
    accounts: twoAccounts,
    pathPayments: [{
      alias: "direct-path", type: "strictSend", from: "issuer", to: "holder",
      sendAsset: "native", sendAmount: "1", destAsset: "native", destMin: "1",
    }],
  },
  "reset-recovery": {
    ...issuedAsset,
    dataEntries: [{ account: "holder", name: "fixture", value: "reset-demo" }],
  },
} satisfies Record<string, FixtureResources>;

export type FixtureTemplate = keyof typeof templates;

export const FIXTURE_TEMPLATE_DESCRIPTIONS = {
  account: "One funded test account",
  trustline: "Two test accounts, an issued asset and a trustline",
  payment: "Two test accounts and a native payment (requires payment approval)",
  "authorized-asset": "An issuer that explicitly authorizes the holder",
  "insufficient-limit": "Intentional failure: an issued payment above the holder's limit",
  "missing-account": "Expected missing state: a derived account with no funding",
  "signer-change": "Add a secondary signer while keeping the account's master signer",
  "path-payment": "A direct native path payment (requires payment approval)",
  "reset-recovery": "Trustline and data entry for a disposable Quickstart reset exercise",
} as const satisfies Record<FixtureTemplate, string>;

export function isFixtureTemplate(value: unknown): value is FixtureTemplate {
  return typeof value === "string" && Object.hasOwn(templates, value);
}

export function fixtureResources(template: FixtureTemplate): FixtureResources {
  return templates[template];
}
