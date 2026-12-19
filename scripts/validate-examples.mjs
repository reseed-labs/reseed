#!/usr/bin/env node
/**
 * Example-validation automation (issue #108).
 *
 * Runs the built CLI (`apps/cli/dist/bin.js validate --json`) over every
 * shipped example manifest and asserts the expected outcome per file:
 * valid examples (examples/manifests/valid-*.json and every
 * examples/recipes/*.manifest.json) must exit 0; the invalid fixtures must
 * exit 3 with their pinned diagnostic codes. Fully offline; `validate`
 * never touches the network.
 *
 * Usage: npm run build && node scripts/validate-examples.mjs [rootDir]
 * Exit code: 0 when every example matches its expectation, 1 otherwise.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function expectedCases(root) {
  const cases = [
    { file: "examples/manifests/valid-minimal.json", expectExit: 0 },
    { file: "examples/manifests/valid-full.json", expectExit: 0 },
    { file: "examples/manifests/valid-offers.json", expectExit: 0 },
    {
      file: "examples/manifests/invalid-network.json",
      expectExit: 3,
      expectCode: "MAINNET_REFUSED",
    },
    {
      file: "examples/manifests/invalid-account-reference.json",
      expectExit: 3,
      expectCode: "MISSING_REFERENCE",
    },
  ];
  const recipesDir = join(root, "examples/recipes");
  if (existsSync(recipesDir)) {
    const recipes = readdirSync(recipesDir)
      .filter((name) => name.endsWith(".manifest.json"))
      .sort();
    for (const name of recipes) {
      cases.push({ file: `examples/recipes/${name}`, expectExit: 0 });
    }
  }
  return cases;
}

function payloadCodes(payload) {
  const codes = [];
  if (Array.isArray(payload?.diagnostics)) {
    for (const diagnostic of payload.diagnostics) {
      if (typeof diagnostic?.code === "string") {
        codes.push(diagnostic.code);
      }
    }
  }
  if (typeof payload?.error?.code === "string") {
    codes.push(payload.error.code);
  }
  return codes;
}

async function validateOne(binPath, filePath) {
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      binPath,
      "validate",
      filePath,
      "--json",
    ]);
    return { exitCode: 0, stdout };
  } catch (error) {
    const code = typeof error?.code === "number" ? error.code : 1;
    const stdout = typeof error?.stdout === "string" ? error.stdout : "";
    return { exitCode: code, stdout };
  }
}

export async function runValidation(root) {
  const resolvedRoot = resolve(root);
  const binPath = join(resolvedRoot, "apps/cli/dist/bin.js");
  if (!existsSync(binPath)) {
    return {
      lines: [],
      failures: [
        `Built CLI not found at apps/cli/dist/bin.js. Run "npm run build" first.`,
      ],
      checked: 0,
    };
  }

  const lines = [];
  const failures = [];
  const cases = expectedCases(resolvedRoot);
  for (const exampleCase of cases) {
    const { file, expectExit, expectCode } = exampleCase;
    const filePath = join(resolvedRoot, file);
    if (!existsSync(filePath)) {
      failures.push(`${file}: missing example file`);
      continue;
    }
    const { exitCode, stdout } = await validateOne(binPath, filePath);
    let payload;
    try {
      payload = JSON.parse(stdout);
    } catch {
      failures.push(`${file}: CLI did not emit JSON output`);
      continue;
    }
    const codes = payloadCodes(payload);
    if (exitCode !== expectExit) {
      failures.push(
        `${file}: expected exit ${expectExit}, got ${exitCode} (codes: ${codes.join(", ") || "none"})`,
      );
      continue;
    }
    if (expectCode !== undefined && !codes.includes(expectCode)) {
      failures.push(
        `${file}: expected diagnostic ${expectCode}, got codes: ${codes.join(", ") || "none"}`,
      );
      continue;
    }
    lines.push(`PASS ${file}`);
  }
  return { lines, failures, checked: cases.length };
}

async function main() {
  const root = resolve(process.argv[2] ?? process.cwd());
  const { lines, failures, checked } = await runValidation(root);
  for (const line of lines) {
    console.log(line);
  }
  if (failures.length > 0) {
    console.error(`validate:examples failed (${failures.length} issue(s)):`);
    for (const failure of failures) {
      console.error(`  - ${failure}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`validate:examples passed (${checked} files).`);
}

main().catch((error) => {
  console.error(
    `validate:examples failed to run: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
