import { execFileSync } from "node:child_process";

// Inspect local Git objects only. Never check out or execute the historical change.
function git(...args) {
  try {
    return execFileSync("git", ["--no-replace-objects", "--no-lazy-fetch", ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error("Git could not verify local history. Check Git support, origin/main and the fetched PR objects.");
  }
}

function reviewRange(args) {
  if (args.length !== 3 || !args.every((sha) => /^[0-9a-f]{40}$/.test(sha))) {
    throw new Error("Supply full lowercase SHAs for the parent, final PR head and squash commit.");
  }
  const [parent, head, squash] = args;
  if (git("rev-parse", "--is-shallow-repository") !== "false") {
    throw new Error("Use a complete clone to check ancestry.");
  }
  for (const sha of args) {
    if (git("cat-file", "-t", sha) !== "commit") throw new Error("Each SHA must identify a commit.");
  }

  const main = git("rev-parse", "--verify", "refs/remotes/origin/main");
  if (!git("rev-list", "--first-parent", parent + ".." + main).split("\n").includes(squash)) {
    throw new Error("The squash commit must be on the first-parent history of origin/main.");
  }
  if (git("rev-list", "--parents", "-1", squash) !== squash + " " + parent) {
    throw new Error("The recorded parent must be the squash commit's only parent.");
  }
  if (git("merge-base", parent, head) !== parent) {
    throw new Error("The final PR head must include the recorded parent.");
  }
  const tree = git("rev-parse", squash + "^{tree}");
  if (tree !== git("rev-parse", head + "^{tree}")) throw new Error("The final PR and squash trees differ.");
  if (tree === git("rev-parse", parent + "^{tree}")) throw new Error("The historical diff is empty.");

  console.log("Local origin/main " + main);
  console.log("Final PR head " + head + " matches squash tree " + tree);
  console.log("Review the full diff. Independent findings and owner response remain separate.");
  console.log("git --no-replace-objects --no-lazy-fetch diff --no-ext-diff --no-textconv " + parent + " " + squash + " --");
}

try {
  reviewRange(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
