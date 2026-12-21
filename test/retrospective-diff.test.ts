import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const script = resolve(import.meta.dirname, "../scripts/retrospective-diff.mjs");
const cwd = mkdtempSync(join(tmpdir(), "reseed-review-"));
const env = {
  PATH: process.env["PATH"], SystemRoot: process.env["SystemRoot"], HOME: cwd,
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(cwd, "empty-config"),
  GIT_AUTHOR_NAME: "Test author", GIT_AUTHOR_EMAIL: "author@example.invalid",
  GIT_COMMITTER_NAME: "Test committer", GIT_COMMITTER_EMAIL: "committer@example.invalid",
};
const git = (args: string[], input = "") =>
  execFileSync("git", args, { cwd, env, input, encoding: "utf8" }).trim();
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8" });
const commit = (tree: string, message: string, ...parents: string[]) =>
  git(["commit-tree", tree, "-m", message, ...parents.flatMap((id) => ["-p", id])]);

let base: string, head: string, squash: string, stale: string, empty: string, merge: string;

beforeAll(() => {
  git(["init", "--bare", "--initial-branch=main", "--object-format=sha1", "."]);
  const original = git(["mktree"]);
  const blob = git(["hash-object", "-w", "--stdin"], "fixture");
  const changed = git(["mktree"], "100644 blob " + blob + "\tfixture.txt\n");
  const root = commit(original, "root");
  base = commit(original, "base", root);
  stale = commit(changed, "prior head", root);
  head = commit(changed, "final head", base);
  squash = commit(changed, "squash", base);
  empty = commit(changed, "no change", squash);
  merge = commit(original, "two parents", empty, head);
  git(["update-ref", "refs/remotes/origin/main", merge]);
}, 15_000);

afterAll(() => {
  rmSync(cwd, { recursive: true, force: true });
});

function expectRejected(args: string[], reason: string): void {
  const result = run(...args);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(reason);
}

it("prints the historical parent-to-squash diff even after main changes", () => {
  const result = run(base, head, squash);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("--no-ext-diff --no-textconv " + base + " " + squash + " --");
  expect(result.stdout).toContain("Independent findings and owner response remain separate");
  expect(git(["rev-parse", "refs/remotes/origin/main"])).toBe(merge);
});

it("rejects stale or different heads and a side branch with the same tree", () => {
  expectRejected([base, stale, squash], "must include the recorded parent");
  expectRejected([base, base, squash], "trees differ");
  expectRejected([base, squash, head], "first-parent history");
}, 15_000);

it("rejects an incorrect parent, a multi-parent merge and an empty diff", () => {
  expectRejected([base, head, empty], "only parent");
  expectRejected([empty, head, merge], "only parent");
  expectRejected([squash, empty, empty], "empty");
}, 15_000);

it("rejects refs, missing objects and unexpected arguments without suggesting a diff", () => {
  expectRejected(["HEAD", head, squash], "full lowercase SHAs");
  expectRejected([base, "0".repeat(40), squash], "could not verify");
  expectRejected([base, head, squash, "--help"], "full lowercase SHAs");
  expectRejected([base, git(["rev-parse", head + "^{tree}"]), squash], "must identify a commit");
}, 15_000);
