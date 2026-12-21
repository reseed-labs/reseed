import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { deriveAccountPublicKey, FriendbotClient, StellarRpcClient } from "@reseed-labs/stellar";
import { expect, it } from "vitest";
import { startDisposableQuickstart } from "./quickstart-harness.js";

const exec = promisify(execFile);
// Test-only seed for the disposable network.
const seed = "reseed-quickstart-sponsorship-test-only";

it("creates sponsored entries and recovers their atomic windows without replay", async () => {
  const instance = await startDisposableQuickstart("reseed-sponsorship-cli");
  const dir = await mkdtemp(join(tmpdir(), "reseed-sponsorship-cli-"));
  try {
    await instance.waitForReady();
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    const address = (alias: string) => deriveAccountPublicKey({ rootSeed: seed, network: "quickstart", alias }).publicKey;
    for (const alias of ["sponsor", "issuer"]) {
      await new FriendbotClient("quickstart", { friendbotUrl: instance.friendbotUrl }).fundAccount(address(alias));
    }
    await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
    const manifestPath = join(dir, "manifest.json");
    const evidencePath = join(dir, "evidence.json");
    const manifest = {
      version: 2, network: "quickstart", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "sponsor", source: "derived" }, { alias: "issuer", source: "derived" },
        { alias: "holder", source: "derived", funding: { method: "createAccount", from: "sponsor", startingBalance: "10" } }],
      assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
      trustlines: [{ account: "holder", asset: "credit" }],
      dataEntries: [{ account: "holder", name: "label", value: "example" }],
      sponsorships: [
        { alias: "holder-reserve", sponsor: "sponsor", targetStep: "account:holder" },
        { alias: "line-reserve", sponsor: "sponsor", targetStep: "trustline:0" },
        { alias: "data-reserve", sponsor: "sponsor", targetStep: "data:0" },
      ],
    };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const apply = async () => {
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          const output = await exec(process.execPath, [resolve("apps/cli/dist/bin.js"), "apply", manifestPath,
            "--json", "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath, "--allow-payments"], {
            env: { ...process.env, RESEED_TEST_SEED: seed }, timeout: 120_000,
          });
          expect(output.stdout + output.stderr).not.toContain(seed);
          return;
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string };
          expect((failure.stdout ?? "") + (failure.stderr ?? "")).not.toContain(seed);
          const parsed = JSON.parse(failure.stdout ?? "{}") as { halt?: { code?: string } };
          if (parsed.halt?.code === "OBSERVATION_NOT_TERMINAL_SUCCESS") {
            await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
            continue;
          }
          throw new Error(`Sponsorship apply failed: ${failure.stdout ?? ""}`, { cause: error });
        }
      }
      throw new Error("Sponsorship observation did not settle.");
    };
    await apply();
    expect(await rpc.getAccountEntry(address("holder"))).not.toBeNull();
    expect(await rpc.getTrustlineEntry(address("holder"), { type: "issued", code: "TEST", issuer: address("issuer") })).not.toBeNull();
    expect((await rpc.getDataEntry(address("holder"), "label"))?.valueUtf8).toBe("example");
    const history = async () => {
      type History = { attempts: { actionKind: string; stage: string }[] };
      const document = JSON.parse(await readFile(evidencePath, "utf8")) as History & { history?: History };
      return document.history ?? document;
    };
    const first = await history();
    expect(first.attempts.filter((attempt) => attempt.actionKind === "sponsor")).toHaveLength(3);
    expect(first.attempts.every((attempt) => attempt.stage === "success")).toBe(true);
    await apply();
    expect((await history()).attempts).toHaveLength(first.attempts.length);
    const revoked = { ...manifest, sponsorshipRevocations: [
      { alias: "line", sponsorship: "line-reserve" }, { alias: "data", sponsorship: "data-reserve" },
      { alias: "account", sponsorship: "holder-reserve" },
    ] };
    await writeFile(manifestPath, JSON.stringify(revoked));
    await apply();
    const after = await history();
    expect(after.attempts.filter((attempt) => attempt.actionKind === "revokeSponsorship")).toHaveLength(3);
    expect(after.attempts.every((attempt) => attempt.stage === "success")).toBe(true);
    await apply();
    expect((await history()).attempts).toHaveLength(after.attempts.length);
  } finally {
    await instance.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 300_000);
