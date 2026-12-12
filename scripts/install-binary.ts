import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** Atomically replace the binary. Return false if the same executable is already installed. */
export const installBinary = (built: string, target: string): boolean => {
  try {
    if ((statSync(target).mode & 0o777) === 0o755 && readFileSync(target).equals(readFileSync(built))) return false;
  } catch {
    // No target yet: install it.
  }
  mkdirSync(dirname(target), { recursive: true });
  const staged = join(dirname(target), `.agent-gh.${process.pid}.tmp`);
  try {
    copyFileSync(built, staged);
    chmodSync(staged, 0o755);
    renameSync(staged, target);
  } finally {
    rmSync(staged, { force: true });
  }
  return true;
};
