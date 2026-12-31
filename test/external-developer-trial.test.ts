import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string): string => readFileSync(resolve(root, file), "utf8");
const guide = read("docs/external-developer-trial.md");
const fixture = "examples/tutorials/local-fixture.json";

function run(args: string[]): unknown {
  // Run only these test-owned arguments, never arbitrary commands from Markdown.
  return JSON.parse(execFileSync(process.execPath, args, {
    cwd: root, encoding: "utf8", env: {}, timeout: 10_000,
  })) as unknown;
}

it("reproduces the offline trial without a seed and explains the trustline dependencies", () => {
  const example = ["examples/integrations/plan.mjs", fixture];
  const cli = ["apps/cli/dist/bin.js", "plan", fixture, "--json"];
  const steps = [
    { id: "account:issuer", kind: "account", wave: 0 },
    { id: "account:holder", kind: "account", wave: 0 },
    { id: "asset:usd", kind: "asset", wave: 1 },
    { id: "data:0", kind: "dataEntry", wave: 1 },
    { id: "trustline:0", kind: "trustline", wave: 2 },
  ];
  const summary = run(example);
  expect(summary).toMatchObject({ network: "quickstart", waves: 3 });
  expect(summary).toHaveProperty("steps", expect.arrayContaining([
    expect.objectContaining({ id: "trustline:0", wave: 2 }),
  ]));
  expect(summary).not.toHaveProperty("steps", expect.arrayContaining([
    expect.objectContaining({ dependsOn: expect.anything() }),
  ]));
  expect(guide).toContain("`dependsOn` fields in the CLI JSON");
  const plan = run(cli);
  expect(plan).toMatchObject({
    ok: true, network: "quickstart", waveCount: 3, preview: { observation: "static" },
  });
  for (const result of [summary, plan]) {
    expect(result).toHaveProperty("steps.length", steps.length);
    for (const step of steps) {
      expect(result).toHaveProperty("steps", expect.arrayContaining([expect.objectContaining(step)]));
    }
  }
  expect(plan).toHaveProperty("steps", expect.arrayContaining([
    expect.objectContaining({ id: "trustline:0", wave: 2, dependsOn: ["account:holder", "asset:usd"] }),
  ]));
  for (const args of [example, cli]) expect(guide).toContain("node " + args.join(" "));
});

it("starts from main and keeps the recovery exercise ahead of cleanup", () => {
  expect(guide).toContain("git clone --branch main");
  expect(guide).toContain("git rev-parse HEAD");
  expect(guide).toContain("git status --porcelain");
  expect(guide).not.toMatch(/pull\/\d+\/head/);
  expect(guide).toContain("npm ci --ignore-scripts");
  expect(guide).toContain("Node.js `24.13.0` and npm `11.6.2`");
  const inspect = guide.indexOf("inspect --network quickstart");
  expect(inspect).toBeGreaterThan(0);
  expect(guide.indexOf('docker stop "$container_id"')).toBeGreaterThan(inspect);
  expect(guide).not.toContain("docker stop reseed-quickstart");
  expect(guide).toContain("https://github.com/reseed-labs/reseed/issues/new?template=feedback.md");
});
