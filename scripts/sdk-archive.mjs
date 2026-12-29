import { gunzipSync, gzipSync } from "node:zlib";
import { integrity, sdk } from "./stellar-distribution.mjs";

const block = 512;

// Only the pinned SDK's npm USTAR regular files are supported. Never extract
// paths here. Only return the exact archive approved for installation.
export function normalizeSdkArchive(archive, bins) {
  const executables = new Set(Object.values(bins).map((path) => "package/" + path.replace(/^\.\//, "")));
  const tar = gunzipSync(archive, { maxOutputLength: 64 * 1024 * 1024 });
  let offset = 0;
  while (offset < tar.length - 2 * block) {
    const header = tar.subarray(offset, offset + block);
    const name = header.toString("utf8", 0, 100).split("\0", 1)[0];
    const size = header.toString("latin1", 124, 136);
    if (header[156] !== 0x30 || header.toString("latin1", 257, 263) !== "ustar\0" ||
        header[345] !== 0 || !/^[0-7]+ \0$/.test(size)) {
      throw new Error("Unexpected SDK tar header.");
    }

    // A tar checksum treats its own eight bytes as spaces.
    const checksum = () => header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    const encodedChecksum = () => checksum().toString(8).padStart(6, "0") + " \0";
    if (header.toString("latin1", 148, 156) !== encodedChecksum()) throw new Error("Invalid SDK tar checksum.");

    const mode = header.toString("latin1", 100, 108);
    if (executables.delete(name)) {
      if (mode !== "000644 \0" && mode !== "000755 \0") throw new Error("Unexpected SDK executable mode.");
      header.write("000755 \0", 100, "latin1");
      header.write(encodedChecksum(), 148, "latin1");
    } else if (mode !== "000644 \0") {
      throw new Error("Unexpected SDK file mode.");
    }
    offset += block + Math.ceil(Number.parseInt(size, 8) / block) * block;
  }
  if (executables.size || offset !== tar.length - 2 * block || !tar.subarray(offset).every((byte) => byte === 0)) {
    throw new Error("Incomplete SDK tar archive.");
  }

  // Match npm's portable level-9 gzip stream, including its OS-neutral ID.
  const packed = gzipSync(tar, { level: 9 });
  packed[9] = 255;
  const derived = integrity(packed);
  if (derived !== sdk.integrity) throw new Error(`Generated SDK integrity differs from the reviewed pin (${derived}).`);
  return packed;
}
