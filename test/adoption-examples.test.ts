import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { validateAndBuildExecutionPlan } from "@reseed/core";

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
