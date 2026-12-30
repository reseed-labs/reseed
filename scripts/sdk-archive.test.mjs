import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { normalizeSdkArchive, readSdkArchiveBody } from "./sdk-archive.mjs";
import { integrity, sdk, sdkArchive } from "./stellar-distribution.mjs";

const reviewed = await readFile(new URL("../" + sdkArchive, import.meta.url));
assert.equal(integrity(reviewed), sdk.integrity);
const bins = {
  "stellar-js": "./bin/stellar-js",
  "stellar-sdk": "./bin/stellar-js",
  "stellar-contract-bindings-typescript": "./bin/stellar-contract-bindings-typescript",
};

// Modify the actual reviewed fixture independently of the production tar walker.
function changeMode(tar, path, mode) {
  const start = tar.indexOf("package/" + path + "\0");
  assert.ok(start >= 0 && start % 512 === 0);
  const header = tar.subarray(start, start + 512);
  assert.equal(header.toString("ascii", 100, 106), path.startsWith("bin/") ? "000755" : "000644");
  header.write(mode, 100);
  header.fill(32, 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, "0") + " \0", 148);
}

test("Windows, POSIX and mixed bin modes converge to the exact reviewed SDK bytes", () => {
  assert.deepEqual(normalizeSdkArchive(reviewed, bins), reviewed);
  const tar = gunzipSync(reviewed);
  for (const path of ["bin/stellar-js", "bin/stellar-contract-bindings-typescript"]) {
    changeMode(tar, path, "000644");
    const input = gzipSync(tar, { level: 9 });
    assert.deepEqual(normalizeSdkArchive(input, bins), reviewed);
  }
});

test("missing executables, unexpected permissions and invalid checksums fail closed", () => {
  assert.throws(() => normalizeSdkArchive(reviewed, { ...bins, missing: "./bin/missing" }), /Incomplete/);
  const tar = gunzipSync(reviewed);
  changeMode(tar, "LICENSE", "000755");
  assert.throws(() => normalizeSdkArchive(gzipSync(tar), bins), /file mode/);
  const bad = gunzipSync(reviewed);
  bad[100] ^= 1;
  assert.throws(() => normalizeSdkArchive(gzipSync(bad), bins), /checksum/);
});

test("normalizing the executables never authorizes a changed payload", () => {
  const tar = gunzipSync(reviewed);
  changeMode(tar, "bin/stellar-js", "000644");
  tar[512] ^= 1;
  assert.throws(() => normalizeSdkArchive(gzipSync(tar), bins), /reviewed pin/);
});

test("SDK archive reads preserve bytes from multiple chunks", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2));
      controller.enqueue(Uint8Array.of(3));
      controller.close();
    },
  });
  assert.deepEqual(await readSdkArchiveBody(body), Buffer.from([1, 2, 3]));
  await assert.rejects(readSdkArchiveBody(null), /no archive body/);
});

test("SDK archive reads stop and cancel the stream when the byte limit is exceeded", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 * 1024));
      controller.enqueue(Uint8Array.of(1));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(readSdkArchiveBody(body), /exceeds the 16 MiB download limit/);
  assert.equal(cancelled, true);
});
