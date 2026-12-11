import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctor, install, installInstructions, instructionsBlock, staleInstructions, supportsConfigHooks } from "../src/install.ts";

test("supportsConfigHooks matches git >= 2.53", () => {
  expect(supportsConfigHooks("git version 2.52.9")).toBe(false);
  expect(supportsConfigHooks("git version 2.53.0")).toBe(true);
  expect(supportsConfigHooks("git version 2.56.1")).toBe(true);
  expect(supportsConfigHooks("git version 3.0.0")).toBe(true);
});

test("installInstructions writes managed block only for installed harnesses, including agy only when antigravity-cli exists", () => {
  const home = mkdtempSync(join(tmpdir(), "agent-gh-home-"));
  mkdirSync(join(home, ".gemini"));
  expect(installInstructions(home)).toEqual([]);

  mkdirSync(join(home, ".claude"));
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "top\n");
  mkdirSync(join(home, ".gemini", "antigravity-cli"));

  const written = installInstructions(home);
  expect(written).toEqual([join(home, ".claude", "CLAUDE.md"), join(home, ".gemini", "AGENTS.md")]);
  expect(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8")).toBe(`top\n\n${instructionsBlock()}\n`);
  expect(readFileSync(join(home, ".gemini", "AGENTS.md"), "utf8")).toBe(`${instructionsBlock()}\n`);
  expect(staleInstructions(home)).toEqual([]);

  // Idempotent on rerun.
  installInstructions(home);
  expect(readFileSync(join(home, ".gemini", "AGENTS.md"), "utf8")).toBe(`${instructionsBlock()}\n`);
});

test("install configures global git hook and doctor reports ok on an isolated HOME", () => {
  const home = mkdtempSync(join(tmpdir(), "agent-gh-inst-"));
  mkdirSync(join(home, ".claude"));
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  Bun.spawnSync(["git", "config", "--global", "user.name", "Test User"], { env });
  Bun.spawnSync(["git", "config", "--global", "user.email", "test@example.com"], { env });

  const installLogs: string[] = [];
  expect(install({ home, agentGh: "/usr/local/bin/agent-gh", env, print: (l) => installLogs.push(l) })).toBe(0);
  expect(installLogs.join("\n")).toContain("instructions: updated");

  const docLogs: string[] = [];
  doctor({ home, agentGh: "/usr/local/bin/agent-gh", env, print: (l) => docLogs.push(l) });
  expect(docLogs.join("\n")).toContain("ok   git author:");
  expect(docLogs.join("\n")).toContain("ok   instructions:");
});
