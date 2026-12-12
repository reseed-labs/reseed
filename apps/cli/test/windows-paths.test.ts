import { describe, expect, it } from "vitest";
import { CLI_EXIT_CODES } from "../src/exit-codes.js";
import { CliOperationError } from "../src/io.js";
import {
  CHECKPOINT_TARGET_INVALID_ERROR_CODE,
  INVALID_FILE_PATH_ERROR_CODE,
  isWindowsDriveOrUncPath,
  normalizeCliFilePath,
  validateCheckpointFileTarget,
} from "../src/paths.js";

function expectCliError(
  run: () => unknown,
  expectedExit: number,
  expectedCode: string,
): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught, "expected a CliOperationError to be thrown").toBeInstanceOf(
    CliOperationError,
  );
  if (caught instanceof CliOperationError) {
    expect(typeof caught.exitCode).toBe("number");
    expect(caught.exitCode).toBe(expectedExit);
    expect(typeof caught.errorCode).toBe("string");
    expect(caught.errorCode).toBe(expectedCode);
    expect(caught.message.length).toBeGreaterThan(0);
  }
}

describe("normalizeCliFilePath", () => {
  it("normalizes POSIX paths lexically", () => {
    expect(normalizeCliFilePath("/home/user/manifest.json")).toBe(
      "/home/user/manifest.json",
    );
    expect(normalizeCliFilePath("relative/dir/manifest.json")).toBe(
      "relative/dir/manifest.json",
    );
    expect(normalizeCliFilePath("./manifest.json")).toBe("manifest.json");
    expect(normalizeCliFilePath("a//b.json")).toBe("a/b.json");
    expect(normalizeCliFilePath("./a/../manifest.json")).toBe("manifest.json");
    expect(normalizeCliFilePath("dir/sub/../../manifest.json")).toBe(
      "manifest.json",
    );
    expect(normalizeCliFilePath("/home//user/./manifest.json")).toBe(
      "/home/user/manifest.json",
    );
  });

  it("normalizes simulated Windows drive paths on any platform", () => {
    expect(normalizeCliFilePath("C:\\reseed\\manifest.json")).toBe(
      "C:/reseed/manifest.json",
    );
    expect(normalizeCliFilePath("D:\\mixed/seps\\file.json")).toBe(
      "D:/mixed/seps/file.json",
    );
    expect(normalizeCliFilePath("c:\\reseed\\manifest.json")).toBe(
      "c:/reseed/manifest.json",
    );
    expect(normalizeCliFilePath("E:/reseed//manifest.json")).toBe(
      "E:/reseed/manifest.json",
    );
  });

  it("normalizes UNC paths preserving the leading double separator", () => {
    expect(normalizeCliFilePath("\\\\server\\share\\manifest.json")).toBe(
      "//server/share/manifest.json",
    );
    expect(normalizeCliFilePath("//server/share/manifest.json")).toBe(
      "//server/share/manifest.json",
    );
    expect(normalizeCliFilePath("//server//share//manifest.json")).toBe(
      "//server/share/manifest.json",
    );
  });

  it("trims whitespace and strips one pair of surrounding quotes", () => {
    expect(normalizeCliFilePath('  "C:\\reseed\\manifest.json"  ')).toBe(
      "C:/reseed/manifest.json",
    );
    expect(normalizeCliFilePath("'/home/user/manifest.json'")).toBe(
      "/home/user/manifest.json",
    );
    expect(normalizeCliFilePath("  /home/user/manifest.json  ")).toBe(
      "/home/user/manifest.json",
    );
  });

  it("rejects empty, NUL-bearing, and non-string paths with exit 2", () => {
    for (const bad of ["", "   ", '""', "''"]) {
      expectCliError(
        () => normalizeCliFilePath(bad),
        CLI_EXIT_CODES.USAGE_ERROR,
        INVALID_FILE_PATH_ERROR_CODE,
      );
    }
    expectCliError(
      () => normalizeCliFilePath("foo\0bar.json"),
      CLI_EXIT_CODES.USAGE_ERROR,
      INVALID_FILE_PATH_ERROR_CODE,
    );
    expectCliError(
      () => normalizeCliFilePath(42 as unknown as string),
      CLI_EXIT_CODES.USAGE_ERROR,
      INVALID_FILE_PATH_ERROR_CODE,
    );
  });

  it("rejects trailing directory separators and roots with exit 2", () => {
    for (const bad of ["foo/", "foo\\", "C:\\dir\\", "dir/sub/", "/", "C:\\", "C:/"]) {
      expectCliError(
        () => normalizeCliFilePath(bad),
        CLI_EXIT_CODES.USAGE_ERROR,
        INVALID_FILE_PATH_ERROR_CODE,
      );
    }
  });
});

describe("validateCheckpointFileTarget", () => {
  it("returns normalized file targets", () => {
    expect(validateCheckpointFileTarget("C:\\reseed\\checkpoint.json")).toBe(
      "C:/reseed/checkpoint.json",
    );
    expect(validateCheckpointFileTarget("/tmp/checkpoint.json")).toBe(
      "/tmp/checkpoint.json",
    );
    expect(validateCheckpointFileTarget("\\\\server\\share\\checkpoint.json")).toBe(
      "//server/share/checkpoint.json",
    );
  });

  it("rejects directory-shaped targets with exit 4", () => {
    for (const bad of [
      "C:\\reseed\\",
      "/tmp/",
      "//server/share",
      "\\\\server\\share",
      "C:",
      "",
      "foo\0bar.json",
    ]) {
      expectCliError(
        () => validateCheckpointFileTarget(bad),
        CLI_EXIT_CODES.RPC_OR_IO_ERROR,
        CHECKPOINT_TARGET_INVALID_ERROR_CODE,
      );
    }
  });
});

describe("isWindowsDriveOrUncPath", () => {
  it("classifies drive and UNC paths", () => {
    for (const value of [
      "C:\\reseed\\manifest.json",
      "C:/reseed/manifest.json",
      "c:manifest.json",
      "\\\\server\\share\\manifest.json",
      "//server/share/manifest.json",
      "/\\server/share/manifest.json",
    ]) {
      expect(isWindowsDriveOrUncPath(value), value).toBe(true);
    }
  });

  it("classifies POSIX and relative paths as non-Windows", () => {
    for (const value of [
      "/home/user/manifest.json",
      "relative/path/manifest.json",
      "relative\\path\\manifest.json",
      "./manifest.json",
      "C",
      "",
    ]) {
      expect(isWindowsDriveOrUncPath(value), value).toBe(false);
    }
  });
});
