import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Env } from "./identity.ts";

export const supportsConfigHooks = (versionText: string): boolean => {
  const m = /git version (\d+)\.(\d+)/.exec(versionText);
  return m !== null && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 53));
};

const run = (cmd: string[], env: Env) => {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
  try {
    const r = Bun.spawnSync(cmd, { env: clean, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode ?? 1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  } catch {
    return { code: 127, stdout: "", stderr: "" };
  }
};

export type Deps = { readonly home: string; readonly agentGh: string; readonly env: Env; readonly print: (line: string) => void };

/** `agent-gh install`: sets global git commit-msg hook (git >= 2.53) and removes retired v1 pre-push hook. */
export const install = (deps: Deps): number => {
  const version = run(["git", "--version"], deps.env).stdout.trim();
  if (!supportsConfigHooks(version)) {
    deps.print(`commit-msg hook: ${version || "git"} is older than 2.53; use .githooks/commit-msg or upgrade git`);
    return 0;
  }
  const cmd = `${/\s/.test(deps.agentGh) ? `'${deps.agentGh.replace(/'/g, `'\\''`)}'` : deps.agentGh} commit-msg`;
  const a = run(["git", "config", "--global", "hook.agent-gh.event", "commit-msg"], deps.env);
  const b = run(["git", "config", "--global", "hook.agent-gh.command", cmd], deps.env);
  if (a.code !== 0 || b.code !== 0) { deps.print("agent-gh install: failed to configure global git hook"); return 1; }
  deps.print(`commit-msg hook: ${cmd}`);

  const oldPush = run(["git", "config", "--global", "--get", "hook.agent-gh-push.command"], deps.env).stdout;
  if (oldPush.includes("agent-gh") && oldPush.includes("pre-push")) {
    run(["git", "config", "--global", "--remove-section", "hook.agent-gh-push"], deps.env);
    deps.print("migrated: removed retired v1 global hook.agent-gh-push");
  }
  if (existsSync(join(deps.home, ".local", "share", "agent-gh", "shims", "gh"))) {
    deps.print("note: legacy v1 shims remain at ~/.local/share/agent-gh/shims; remove them once switched to a bot collaborator login");
  }
  return 0;
};

/** `agent-gh doctor`: checks global commit-msg hook, git author, gh auth, and installed reviewer CLIs. */
export const doctor = (deps: Deps): number => {
  let ok = true;
  const show = (state: "ok  " | "FAIL" | "note", name: string, detail: string) => {
    if (state === "FAIL") ok = false;
    deps.print(`${state} ${name}: ${detail}`);
  };

  const version = run(["git", "--version"], deps.env).stdout.trim();
  if (supportsConfigHooks(version)) {
    const ev = run(["git", "config", "--global", "--get", "hook.agent-gh.event"], deps.env).stdout.trim();
    const cmd = run(["git", "config", "--global", "--get", "hook.agent-gh.command"], deps.env).stdout.trim();
    show(ev === "commit-msg" && cmd.includes("commit-msg") ? "ok  " : "FAIL", "commit hook", cmd || "not set; run `agent-gh install`");
  } else {
    show("note", "commit hook", `${version || "git"} (< 2.53)`);
  }

  const ident = run(["git", "var", "GIT_AUTHOR_IDENT"], deps.env);
  show(ident.code === 0 ? "ok  " : "FAIL", "git author", ident.code === 0 ? `${ident.stdout.trim().split(">")[0]}>` : "unset");

  const gh = run(["gh", "auth", "status"], deps.env);
  const acct = /Logged in to github\.com account (\S+)/.exec(`${gh.stdout}\n${gh.stderr}`)?.[1];
  show(gh.code === 0 ? "ok  " : "note", "gh auth", gh.code === 0 ? (acct ?? "logged in") : "not logged in");

  const bins = (["codex", "claude", "agy"] as const).filter((b) => Bun.which(b) !== null);
  show(bins.length > 0 ? "ok  " : "FAIL", "reviewers", bins.length > 0 ? bins.join(", ") : "none of codex, claude, agy on PATH");

  if (existsSync(join(deps.home, ".local", "share", "agent-gh", "shims", "gh"))) {
    show("note", "v1 cleanup", "legacy ~/.local/share/agent-gh/shims exists");
  }
  return ok ? 0 : 1;
};
