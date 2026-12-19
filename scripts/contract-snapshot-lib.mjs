import { createHash } from "node:crypto";

export function declarationDigest(text) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/^\/\/# sourceMappingURL=.*$/gm, "");
  return createHash("sha256").update(normalized).digest("hex");
}

export function normalizeCliHelp(text) {
  return text.replace(/^Reseed CLI \([^\n)]+\)/, "Reseed CLI (<version>)").replace(/\r\n/g, "\n");
}

export function changedDeclarations(expected, actual) {
  const names = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...names].filter((name) => expected[name] !== actual[name]).sort();
}
