import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { ProjectResolutionError, type ProjectDocumentReader } from "@reseed-labs/core";

/** Resolve references within the project directory, including through symlinks. */
export async function createProjectDocumentReader(projectPath: string): Promise<ProjectDocumentReader> {
  const root = await realpath(dirname(resolve(projectPath)));
  return async (reference: string): Promise<unknown> => {
    let target: string;
    try {
      target = await realpath(resolve(root, ...reference.split("/")));
    } catch {
      throw new ProjectResolutionError("PROJECT_DOCUMENT_UNAVAILABLE", "A project document could not be read.");
    }
    const local = relative(root, target);
    if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
      throw new ProjectResolutionError("PROJECT_PATH_INVALID", "Project documents must stay within the project directory.");
    }
    try {
      const contents = await readFile(target, "utf8");
      return JSON.parse(contents) as unknown;
    } catch {
      throw new ProjectResolutionError("PROJECT_DOCUMENT_INVALID", "A project document could not be read as JSON.");
    }
  };
}
