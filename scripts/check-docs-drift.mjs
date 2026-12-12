#!/usr/bin/env node
/**
 * Standalone offline documentation-drift checker (issue #25).
 *
 * Validates, without any network access:
 * - every relative Markdown link in the documentation corpus
 *   (root README/AGENTS, docs tree, package and app README files)
 *   resolves to a real file on disk;
 * - CLI command names documented in docs/cli-usage.md match
 *   SUPPORTED_CLI_COMMANDS in apps/cli/src/parser.ts;
 * - exit codes documented in the cli-usage.md exit table match
 *   CLI_EXIT_CODES in apps/cli/src/exit-codes.ts;
 * - no documentation uses Horizon endpoints/clients (refusal mentions are fine);
 * - no documentation embeds the refused mainnet passphrase (compared by
 *   SHA-256 network-ID hash only, mirroring the governance test).
 *
 * Usage: node scripts/check-docs-drift.mjs [rootDir]
 * Exit code: 0 when no drift is found, 1 otherwise.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** SHA-256 network ID of the refused mainnet passphrase (hash only, never the literal). */
const REFUSED_MAINNET_NETWORK_ID_HEX =
  "7ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979";

function walkMarkdown(dir) {
  const found = [];
  if (!existsSync(dir)) {
    return found;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...walkMarkdown(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      found.push(fullPath);
    }
  }
  return found;
}

export function collectMarkdownFiles(root) {
  const files = [];
  for (const candidate of ["README.md", "AGENTS.md"]) {
    const fullPath = join(root, candidate);
    if (existsSync(fullPath)) {
      files.push(fullPath);
    }
  }
  files.push(...walkMarkdown(join(root, "docs")));
  for (const scope of ["packages", "apps"]) {
    const scopeDir = join(root, scope);
    if (!existsSync(scopeDir)) {
      continue;
    }
    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const readme = join(scopeDir, entry.name, "README.md");
      if (existsSync(readme)) {
        files.push(readme);
      }
    }
  }
  return files.sort();
}

function readText(filePath) {
  return readFileSync(filePath, "utf8");
}

export function findBrokenLinks(root, files) {
  const issues = [];
  let checked = 0;
  for (const file of files) {
    const text = readText(file);
    for (const match of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1] ?? "";
      if (
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("mailto:") ||
        target.startsWith("#")
      ) {
        continue;
      }
      const relative = target.split("#")[0].split("?")[0];
      if (relative.length === 0) {
        continue;
      }
      checked += 1;
      let decoded = relative;
      try {
        decoded = decodeURIComponent(relative);
      } catch {
        decoded = relative;
      }
      const resolved = resolve(dirname(file), decoded);
      if (!existsSync(resolved)) {
        issues.push(
          `${relativePath(root, file)}: broken relative link "${target}"`,
        );
      }
    }
  }
  return { issues, checked };
}

function relativePath(root, file) {
  return resolve(file).startsWith(resolve(root))
    ? resolve(file).slice(resolve(root).length + 1)
    : file;
}

export function parseSupportedCommands(parserPath) {
  if (!existsSync(parserPath)) {
    return undefined;
  }
  const text = readText(parserPath);
  const match = text.match(/SUPPORTED_CLI_COMMANDS\s*=\s*\[([^\]]*)\]/);
  if (match === null) {
    return undefined;
  }
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

export function parseExitCodes(exitCodesPath) {
  if (!existsSync(exitCodesPath)) {
    return undefined;
  }
  const text = readText(exitCodesPath);
  const block = text.match(/CLI_EXIT_CODES\s*=\s*\{([\s\S]*?)\}\s*as const/);
  if (block === null) {
    return undefined;
  }
  const values = [...block[1].matchAll(/:\s*(\d+)\s*,?/g)].map((m) => Number(m[1]));
  return [...new Set(values)].sort((a, b) => a - b);
}

export function findCommandDrift(root, files) {
  const issues = [];
  const commands = parseSupportedCommands(
    join(root, "apps/cli/src/parser.ts"),
  );
  const usagePath = join(root, "docs/cli-usage.md");
  if (commands === undefined) {
    issues.push("apps/cli/src/parser.ts: SUPPORTED_CLI_COMMANDS not found");
    return issues;
  }
  if (!existsSync(usagePath)) {
    issues.push("docs/cli-usage.md: missing CLI usage guide");
    return issues;
  }
  const usageText = readText(usagePath);
  for (const command of commands) {
    if (!new RegExp(`\\b${command}\\b`).test(usageText)) {
      issues.push(`docs/cli-usage.md: CLI command "${command}" is not documented`);
    }
  }
  void files;
  return issues;
}

export function findExitCodeDrift(root) {
  const issues = [];
  const expected = parseExitCodes(join(root, "apps/cli/src/exit-codes.ts"));
  const usagePath = join(root, "docs/cli-usage.md");
  if (expected === undefined) {
    issues.push("apps/cli/src/exit-codes.ts: CLI_EXIT_CODES not found");
    return issues;
  }
  if (!existsSync(usagePath)) {
    issues.push("docs/cli-usage.md: missing CLI usage guide");
    return issues;
  }
  const usageText = readText(usagePath);
  const documented = new Set(
    [...usageText.matchAll(/\|\s*`(\d+)`\s*\|/g)].map((m) => Number(m[1])),
  );
  for (const code of expected) {
    if (!documented.has(code)) {
      issues.push(
        `docs/cli-usage.md: exit code ${code} is not documented in the exit table`,
      );
    }
  }
  for (const code of documented) {
    if (!expected.includes(code)) {
      issues.push(
        `docs/cli-usage.md: documented exit code ${code} does not exist in CLI_EXIT_CODES`,
      );
    }
  }
  return issues;
}

const HORIZON_PATTERNS = [
  /horizon\.stellar\.org/i,
  /from\s+["'][^"']*horizon[^"']*["']/i,
];

export function findHorizonIssues(root, files) {
  const issues = [];
  for (const file of files) {
    const text = readText(file);
    for (const pattern of HORIZON_PATTERNS) {
      if (pattern.test(text)) {
        issues.push(
          `${relativePath(root, file)}: documentation references Horizon usage (forbidden; RPC only)`,
        );
        break;
      }
    }
  }
  return issues;
}

export function findMainnetPassphraseIssues(root, files) {
  const issues = [];
  for (const file of files) {
    const text = readText(file);
    for (const line of text.split(/\r?\n/)) {
      const candidates = [...line.matchAll(/["'`]([^"'`]{10,120})["'`]/g)].map(
        (m) => m[1] ?? "",
      );
      for (const candidate of candidates) {
        const hash = createHash("sha256").update(candidate, "utf8").digest("hex");
        if (hash === REFUSED_MAINNET_NETWORK_ID_HEX) {
          issues.push(
            `${relativePath(root, file)}: documentation embeds the refused mainnet passphrase`,
          );
        }
      }
    }
  }
  return issues;
}

export function runChecks(root) {
  const resolvedRoot = resolve(root);
  const files = collectMarkdownFiles(resolvedRoot);
  const { issues: linkIssues, checked } = findBrokenLinks(resolvedRoot, files);
  const issues = [
    ...new Set([
      ...linkIssues,
      ...findCommandDrift(resolvedRoot, files),
      ...findExitCodeDrift(resolvedRoot),
      ...findHorizonIssues(resolvedRoot, files),
      ...findMainnetPassphraseIssues(resolvedRoot, files),
    ]),
  ];
  return { issues, fileCount: files.length, linkCount: checked };
}

function main() {
  const root = resolve(process.argv[2] ?? process.cwd());
  let result;
  try {
    result = runChecks(root);
  } catch (error) {
    console.error(
      `Docs drift check failed to run: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
    return;
  }
  if (result.issues.length > 0) {
    console.error(
      `Docs drift detected (${result.issues.length} issue(s) across ${result.fileCount} files):`,
    );
    for (const issue of result.issues) {
      console.error(`  - ${issue}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    `Docs drift check passed (${result.fileCount} files, ${result.linkCount} relative links).`,
  );
}

const invokedAsScript =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedAsScript) {
  main();
}
