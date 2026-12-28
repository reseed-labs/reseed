import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { validateAndBuildExecutionPlan } from "@reseed-labs/core";

describe("developer tutorial fixture", () => {
  it("validates and produces the documented Quickstart resources", async () => {
    const raw: unknown = JSON.parse(await readFile("examples/tutorials/local-fixture.json", "utf8"));
    const plan = validateAndBuildExecutionPlan(raw);
    expect(plan.network).toBe("quickstart");
    expect(plan.steps.map((step) => step.kind)).toEqual(
      expect.arrayContaining(["account", "asset", "trustline", "dataEntry"]),
    );
  });
});

it("uses a supported fixture for every live README step", async () => {
  const readme = await readFile("README.md", "utf8");
  const quickstart = readme.split("## Commands at a glance")[0] ?? "";
  expect(quickstart).toContain("node scripts/wait-quickstart.mjs");
  const commands = quickstart.split("\n").filter((line) => line.startsWith("node apps/cli/dist/bin.js "));
  const manifest = "examples/tutorials/local-fixture.json";
  for (const command of ["validate", "plan", "apply", "verify", "status"]) {
    expect(commands.some((line) => line.startsWith(`node apps/cli/dist/bin.js ${command} ${manifest}`))).toBe(true);
  }
  const applies = commands.filter((line) => line.includes(" apply ") && !line.includes("--dry-run"));
  expect(applies).toHaveLength(2);
  expect(applies[1]).toBe(applies[0]);
  for (const line of applies) {
    expect(line).toContain("--evidence-store");
    expect(line).not.toContain("--allow-payments");
  }
  const fixture: unknown = JSON.parse(await readFile(manifest, "utf8"));
  expect(validateAndBuildExecutionPlan(fixture).steps.every((step) =>
    ["account", "asset", "trustline", "dataEntry"].includes(step.kind))).toBe(true);
});

it("keeps the reviewed Quick Start commands in sync without executing Markdown", async () => {
  const read = async (path: string) => (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
  const readme = await read("README.md");
  const section = readme.split("## Quick Start\n")[1]?.split("\n## ")[0] ?? "";
  // Shell line continuation removes only the backslash and newline. Preserve
  // indentation so a missing separator cannot silently join two arguments.
  const commands = (text: string) => text.replace(/\\\n/g, "").split("\n").map((line) => line.trim());
  const documented = [...section.matchAll(/^```bash\n([\s\S]*?)\n```$/gm)]
    .flatMap((block) => commands(block[1] ?? ""));
  const job = await read(".github/workflows/e2e-quickstart.yml");
  const steps = [...job.matchAll(/^ +(?:- )?run: (.+)$/gm)].map((step) => step[1]);
  const walkthrough = "bash test/readme-quickstart.sh";
  const setup = ["npm run sdk:prepare && npm run sdk:verify", "npm ci --ignore-scripts", "npm run build"];
  expect(steps.filter((step) => [...setup, walkthrough].includes(step ?? "")))
    .toEqual([...setup, walkthrough]);
  const script = commands(await read("test/readme-quickstart.sh"));
  const start = script.findIndex((line) => line.startsWith('container_id="$(docker run '));
  expect(start).toBeGreaterThan(-1);
  const replay = script.slice(start).filter((line) =>
    /^(?:container_id=|docker (?:run|stop) |node |export RESEED_TEST_SEED=|fixture_dir=|unset RESEED_TEST_SEED$)/.test(line));
  expect(documented).toHaveLength(17);
  expect(documented.at(-2)).toBe('docker stop "$container_id"');
  expect([...setup, ...replay]).toEqual(documented);
});
