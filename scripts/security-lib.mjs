const APPROVED_PRODUCTION_LICENSES = new Set(["Apache-2.0", "MIT", "BSD-3-Clause"]);

export function auditLockfile(lock) {
  const issues = [];
  if (lock?.lockfileVersion !== 3 || !lock.packages || typeof lock.packages !== "object") {
    return ["Expected a version 3 package lock."];
  }
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.link || !/(^|\/)node_modules\//.test(path)) continue;
    if (typeof entry.resolved !== "string" || !/^https:\/\/registry\.npmjs\.org\//.test(entry.resolved) ||
      typeof entry.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity) ||
      Buffer.from(entry.integrity.slice(7), "base64").length !== 64) {
      issues.push(`${path}: registry origin or SHA-512 integrity requires review.`);
    }
    if (!entry.dev && !APPROVED_PRODUCTION_LICENSES.has(entry.license)) {
      issues.push(`${path}: production license requires review.`);
    }
  }
  return issues;
}

export function validateSbom(sbom) {
  return sbom?.bomFormat === "CycloneDX" && Array.isArray(sbom.components) &&
    sbom.components.some((item) => item.name === "@stellar/stellar-sdk" && typeof item.version === "string");
}
