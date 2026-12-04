import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, normalize, posix, resolve, sep } from "node:path";
import type { ResearchObjectStore } from "../ports/object-store.js";

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/**
 * Host-filesystem object storage for direct deployments. Keys are constrained
 * to a relative POSIX namespace, writes are atomic, and deletes are idempotent.
 * A future S3-compatible adapter can implement the same narrow port.
 */
export class FileSystemResearchObjectStore implements ResearchObjectStore {
  private readonly root: string;

  constructor(rootDirectory: string) {
    if (!rootDirectory.trim()) throw new Error("Research object-store directory must not be empty");
    this.root = resolve(rootDirectory);
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    void contentType;
    const target = this.targetFor(key);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
    } finally {
      await unlink(temporary).catch((error: unknown) => {
        if (!hasErrorCode(error, "ENOENT")) throw error;
      });
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return await readFile(this.targetFor(key));
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.targetFor(key));
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
  }

  private targetFor(key: string): string {
    if (!key || key.includes("\\") || key.includes("\0") || isAbsolute(key) || posix.isAbsolute(key)) {
      throw new Error("Invalid research object key");
    }
    const normalized = posix.normalize(key);
    if (normalized === ".." || normalized.startsWith("../")) throw new Error("Invalid research object key");
    const target = resolve(this.root, ...normalized.split("/"));
    if (target !== this.root && !target.startsWith(`${normalize(this.root)}${sep}`)) {
      throw new Error("Research object key escapes the configured directory");
    }
    return target;
  }
}
