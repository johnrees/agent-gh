import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

test("compiled binary runs --version and ignores bunfig.toml and .env in cwd", () => {
  const out = join(mkdtempSync(join(tmpdir(), "agent-gh-bin-")), "agent-gh");
  const build = Bun.spawnSync(
    [process.execPath, "build", "src/main.ts", "--compile", "--no-compile-autoload-bunfig", "--no-compile-autoload-dotenv", "--outfile", out],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  expect(build.exitCode).toBe(0);

  const hostile = mkdtempSync(join(tmpdir(), "agent-gh-hostile-"));
  writeFileSync(join(hostile, "bunfig.toml"), 'preload = ["./does-not-exist.ts"]\n');
  writeFileSync(join(hostile, ".env"), "AGENT_GH_MODEL=planted\n");
  const run = Bun.spawnSync([out, "--version"], { cwd: hostile, stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString().trim()).toBe("agent-gh dev");
  expect(run.stderr.toString()).not.toContain("does-not-exist");
}, 20_000);
