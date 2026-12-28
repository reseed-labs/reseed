import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { StellarRpcClient, deriveAccountPublicKey } from "@reseed-labs/stellar";
import { createFilesystemExecutorEvidenceStore } from "../../apps/cli/src/executor-evidence-store.js";
import { startDisposableQuickstart } from "./quickstart-harness.js";

const cases = ["account", "trustline", "payment", "authorized-asset", "insufficient-limit",
  "missing-account", "signer-change", "path-payment", "reset-recovery", "low-reserve"] as const;
let activeInstance: Awaited<ReturnType<typeof startDisposableQuickstart>> | undefined;
let scratch: string;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "reseed-generated-review-"));
  activeInstance = await startDisposableQuickstart("generated-fixtures");
  await activeInstance.waitForReady();
});
afterAll(async () => {
  await activeInstance?.stop();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

it.each(cases)("executes or observes the generated %s scenario", async (template) => {
  const instance = activeInstance;
  if (instance === undefined) throw new Error("Quickstart did not start.");
  // Every generated project gets fresh Quickstart-only test entropy.
  const rootSeed = randomBytes(32).toString("hex");
  const project = join(scratch, template);
  const manifest = join(project, "reseed.json");
  const evidence = join(project, "evidence.json");
  const rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
  const account = (alias: string) => deriveAccountPublicKey({ alias, network: "quickstart", rootSeed }).publicKey;
  const cli = (args: string[]) => {
    const result = spawnSync(process.execPath, [resolve("apps/cli/dist/bin.js"), ...args, "--json"], {
      env: { ...process.env, RESEED_TEST_SEED: rootSeed }, timeout: 90_000, encoding: "utf8",
    });
    if (result.error || result.status === null) throw new Error(`Fixture command did not return: ${args[0] ?? "unknown"}`);
    if ((result.stdout + result.stderr).includes(rootSeed)) throw new Error("Fixture output exposed the test seed.");
    const json = JSON.parse(result.stdout) as Record<string, unknown>;
    return { status: result.status, json };
  };
  const common = [manifest, "--profile", "default", "--rpc-url", instance.rpcUrl, "--evidence-store", evidence];
  expect(cli(["init", project, "--network", "quickstart", "--template",
    template === "low-reserve" ? "trustline" : template]).status).toBe(0);
  if (template === "low-reserve") {
    const path = join(project, "manifest.json");
    const fixture = JSON.parse(await readFile(path, "utf8")) as { accounts: { alias: string; funding?: unknown }[] };
    const holder = fixture.accounts.find(({ alias }) => alias === "holder");
    if (holder === undefined) throw new Error("Expected a holder in the trustline template.");
    holder.funding = { method: "createAccount", from: "issuer", startingBalance: "1.1" };
    await writeFile(path, JSON.stringify(fixture));
  }
  if (template === "missing-account") {
    expect(cli(["verify", ...common])).toMatchObject({ status: 5, json: { signed: false, submitted: false } });
    expect(await rpc.getAccountEntry(account("absent"))).toBeNull();
    return;
  }
  const payment = ["payment", "insufficient-limit", "path-payment"].includes(template);
  const apply = ["apply", ...common, "--friendbot-url", instance.friendbotUrl, ...(payment ? ["--allow-payments"] : [])];
  const result = cli(apply);
  const history = (await createFilesystemExecutorEvidenceStore({ path: evidence, network: "quickstart" }).snapshot()).history;
  if (template === "low-reserve") {
    expect(result.status).toBe(4);
    const halt = result.json["halt"] as { message?: string } | undefined;
    expect(halt?.message).toContain("trustor needs enough available test XLM");
    expect(history.attempts.find((attempt) => attempt.stepKind === "trustline")?.stage).toBe("terminal_failure");
    expect(await rpc.getTrustlineEntry(account("holder"), { type: "issued", code: "RST", issuer: account("issuer") }))
      .toBeNull();
    return;
  }
  if (template === "insufficient-limit") {
    expect(result.status).toBe(4);
    expect(history.attempts.find((attempt) => attempt.stepKind === "payment")?.stage).toBe("terminal_failure");
    expect(await rpc.getTrustlineEntry(account("holder"), { type: "issued", code: "RST", issuer: account("issuer") }))
      .toMatchObject({ balanceStroops: "0", limitStroops: "10000000" });
    return;
  }
  expect(result.status, JSON.stringify({ halt: result.json["halt"], diagnostics: result.json["diagnostics"] })).toBe(0);
  if (template === "authorized-asset") {
    const trustline = await rpc.getTrustlineEntry(account("holder"), { type: "issued", code: "RST", issuer: account("issuer") });
    expect((trustline?.flags ?? 0) & 1).toBe(1);
  }
  if (template === "signer-change") {
    const issuer = await rpc.getAccountEntry(account("issuer"));
    expect(issuer?.signers.some((signer) => signer.weight === 1 &&
      signer.type === "ed25519" && signer.key === account("holder"))).toBe(true);
    expect(issuer?.thresholds.masterWeight).toBe(1);
  }
  const settled = await readFile(evidence, "utf8");
  expect(cli(apply)).toMatchObject({ status: 0, json: { signed: false, submitted: false, friendbotExecutions: [] } });
  expect(await readFile(evidence, "utf8")).toBe(settled);
}, 140_000);
