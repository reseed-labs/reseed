import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const read = (file: string): string => readFileSync(resolve(import.meta.dirname, "..", file), "utf8");

it("matches the confirmed copyright and license in the workspace and lockfile", () => {
  expect(read("LICENSE")).toMatch(/^ +Copyright 2026 Reseed Labs\s*$/m);
  const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { license?: string }> };
  for (const workspace of ["", "apps/cli", "packages/core", "packages/stellar"]) {
    const manifest = JSON.parse(read(workspace ? workspace + "/package.json" : "package.json")) as { license?: string };
    expect(manifest.license).toBe("Apache-2.0");
    expect(lock.packages[workspace]?.license).toBe(manifest.license);
  }
});

it("keeps pre-release security coverage separate from the approved stable policy", () => {
  const policy = read("SECURITY.md");
  expect(policy).toContain("| `main` | Yes |");
  expect(policy).toContain("| Pre-1.0 tags and branches | No |");
  for (const doc of [policy, read("docs/maintainer-guide.md")]) {
    const prose = doc.replace(/\s+/g, " ");
    expect(prose).toContain("latest minor release of each explicitly supported major version");
    expect(prose).toMatch(/owner decision and (a )?public notice/);
  }
});

it("routes public feedback to an existing template and security reports to private intake", () => {
  const form = read(".github/ISSUE_TEMPLATE/feedback.md");
  const url = "https://github.com/reseed-labs/reseed/issues/new?template=feedback.md";
  expect(read("CONTRIBUTING.md")).toContain(url);
  expect(read("docs/maintainer-guide.md")).toContain(url);
  expect(form).toMatch(/^---\r?\nname: Developer feedback/);
  for (const field of ["Task", "Experience", "Suggested improvement", "Environment"]) {
    expect(form).toContain("## " + field);
  }
  for (const prompt of ["commit SHA", "Expected", "Observed", "Repeat", "Recovery", "consent"]) {
    expect(form).toContain(prompt);
  }
  expect(form).toContain("Do not include seeds");
  expect(form).toContain("https://github.com/reseed-labs/reseed/security/advisories/new");
});
