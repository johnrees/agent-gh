import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctor, install, supportsConfigHooks, v1Leftovers } from "../src/install.ts";

test("supportsConfigHooks matches git >= 2.53", () => {
  expect(supportsConfigHooks("git version 2.52.9")).toBe(false);
  expect(supportsConfigHooks("git version 2.53.0")).toBe(true);
  expect(supportsConfigHooks("git version 2.56.1")).toBe(true);
});

test("install removes all retired v1 wiring while preserving user config, and doctor fails before cleanup", () => {
  const home = mkdtempSync(join(tmpdir(), "agent-gh-inst-"));
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (args: string[]) => Bun.spawnSync(["git", ...args], { env, stdout: "pipe", stderr: "pipe" });

  // Set up realistic v1 --agent-machine wiring + unrelated user config that must survive.
  git(["config", "--global", "user.name", "Test User"]);
  git(["config", "--global", "user.email", "test@example.com"]);
  git(["config", "--global", "hook.agent-gh-push.event", "pre-push"]);
  git(["config", "--global", "hook.agent-gh-push.command", "agent-gh guard pre-push"]);
  git(["config", "--global", "--add", "credential.https://github.com.helper", ""]);
  git(["config", "--global", "--add", "credential.https://github.com.helper", "!agent-gh credential"]);
  git(["config", "--global", "credential.https://github.com.useHttpPath", "true"]);
  git(["config", "--global", "--add", "url.https://agent-push@github.com/.pushInsteadOf", "https://github.com/"]);
  git(["config", "--global", "--add", "url.https://github.com/.insteadOf", "git@github.com:"]);
  git(["config", "--global", "--add", "url.https://github.com/.insteadOf", "custom-keep:"]);

  const shimDir = join(home, ".local", "share", "agent-gh", "shims");
  mkdirSync(shimDir, { recursive: true });
  writeFileSync(join(shimDir, "gh"), "#!/bin/sh\n# gh shim from agent-gh 0.1.0\nexec agent-gh gh \"$@\"\n");
  writeFileSync(join(home, ".zshrc"), "export KEEP=1\n\n# >>> agent-gh >>>\nexport PATH=bad\n# <<< agent-gh <<<\n");

  const claudeDir = join(home, ".claude");
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({
    theme: "dark",
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: "echo keep" }] },
        { hooks: [{ type: "command", command: "/Users/x/.local/bin/agent-gh session-env" }] },
      ],
    },
  }, null, 2));
  writeFileSync(join(claudeDir, "CLAUDE.md"), "My notes.\n\n<!-- >>> agent-gh >>> -->\nold v1 block\n<!-- <<< agent-gh <<< -->\n");

  const deps = (logs: string[]) => ({ home, agentGh: "/usr/local/bin/agent-gh", env, print: (l: string) => logs.push(l) });

  // Before install: doctor reports FAIL for v1 cleanup.
  const preLogs: string[] = [];
  expect(doctor(deps(preLogs))).toBe(1);
  expect(preLogs.join("\n")).toContain("FAIL v1 cleanup:");
  expect(v1Leftovers(deps([]))).toHaveLength(7);

  // Install cleans all v1 leftovers and keeps unrelated user config.
  const instLogs: string[] = [];
  expect(install(deps(instLogs))).toBe(0);
  expect(v1Leftovers(deps([]))).toEqual([]);
  expect(existsSync(shimDir)).toBe(false);
  expect(readFileSync(join(home, ".zshrc"), "utf8")).toBe("export KEEP=1\n");
  expect(readFileSync(join(claudeDir, "CLAUDE.md"), "utf8")).toBe("My notes.\n");
  expect(JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8"))).toEqual({
    theme: "dark",
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo keep" }] }] },
  });
  expect(git(["config", "--global", "--get", "hook.agent-gh-push.command"]).exitCode).not.toBe(0);
  expect(git(["config", "--global", "--get", "credential.https://github.com.helper"]).exitCode).not.toBe(0);
  expect(git(["config", "--global", "--get", "url.https://agent-push@github.com/.pushInsteadOf"]).exitCode).not.toBe(0);
  expect(git(["config", "--global", "--get-all", "url.https://github.com/.insteadOf"]).stdout.toString().trim().split("\n")).toEqual([
    "git@github.com:",
    "custom-keep:",
  ]);

  const postLogs: string[] = [];
  doctor(deps(postLogs));
  expect(postLogs.join("\n")).not.toContain("v1 cleanup");
  expect(postLogs.join("\n")).toContain("ok   git author:");
});

test("install preserves coexisting GitHub credential helpers and ~/.local/bin PATH from v1 rc block", () => {
  const home = mkdtempSync(join(tmpdir(), "agent-gh-inst2-"));
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (args: string[]) => Bun.spawnSync(["git", ...args], { env, stdout: "pipe", stderr: "pipe" });

  git(["config", "--global", "--add", "credential.https://github.com.helper", ""]);
  git(["config", "--global", "--add", "credential.https://github.com.helper", "!agent-gh credential"]);
  git(["config", "--global", "--add", "credential.https://github.com.helper", "!/opt/homebrew/bin/gh auth git-credential"]);
  git(["config", "--global", "credential.https://github.com.useHttpPath", "true"]);
  writeFileSync(
    join(home, ".zshrc"),
    'export KEEP=1\n\n# >>> agent-gh >>>\nexport PATH="$HOME/.local/share/agent-gh/shims:$HOME/.local/bin:$PATH"\n# <<< agent-gh <<<\n',
  );

  expect(install({ home, agentGh: "/usr/local/bin/agent-gh", env, print: () => {} })).toBe(0);
  expect(git(["config", "--global", "--get-all", "credential.https://github.com.helper"]).stdout.toString().replace(/\n$/, "").split("\n")).toEqual([
    "",
    "!/opt/homebrew/bin/gh auth git-credential",
  ]);
  expect(git(["config", "--global", "--get", "credential.https://github.com.useHttpPath"]).stdout.toString().trim()).toBe("true");
  expect(readFileSync(join(home, ".zshrc"), "utf8")).toBe('export KEEP=1\n\nexport PATH="$HOME/.local/bin:$PATH"\n');
});
