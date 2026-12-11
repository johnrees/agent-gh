import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctor, install, supportsConfigHooks } from "../src/install.ts";

test("supportsConfigHooks matches git >= 2.53", () => {
  expect(supportsConfigHooks("git version 2.52.9")).toBe(false);
  expect(supportsConfigHooks("git version 2.53.0")).toBe(true);
  expect(supportsConfigHooks("git version 2.56.1")).toBe(true);
});

test("install configures global commit-msg hook, removes legacy v1 pre-push hook, and doctor reports ok", () => {
  const home = mkdtempSync(join(tmpdir(), "agent-gh-inst-"));
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  Bun.spawnSync(["git", "config", "--global", "user.name", "Test User"], { env });
  Bun.spawnSync(["git", "config", "--global", "user.email", "test@example.com"], { env });
  Bun.spawnSync(["git", "config", "--global", "hook.agent-gh-push.event", "pre-push"], { env });
  Bun.spawnSync(["git", "config", "--global", "hook.agent-gh-push.command", "agent-gh guard pre-push"], { env });

  const logs: string[] = [];
  expect(install({ home, agentGh: "/usr/local/bin/agent-gh", env, print: (l) => logs.push(l) })).toBe(0);
  expect(logs.join("\n")).toContain("removed retired v1 global hook.agent-gh-push");
  expect(Bun.spawnSync(["git", "config", "--global", "--get", "hook.agent-gh-push.command"], { env }).exitCode).not.toBe(0);

  const docLogs: string[] = [];
  doctor({ home, agentGh: "/usr/local/bin/agent-gh", env, print: (l) => docLogs.push(l) });
  expect(docLogs.join("\n")).toContain("ok   git author:");
});
