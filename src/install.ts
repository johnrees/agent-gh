import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const RC_FILES = [".zshrc", ".zprofile", ".zshenv", ".bashrc", ".bash_profile", ".profile"] as const;
const RC_BEGIN = "# >>> agent-gh >>>";
const RC_END = "# <<< agent-gh <<<";
const DOC_BEGIN = "<!-- >>> agent-gh >>> -->";
const DOC_END = "<!-- <<< agent-gh <<< -->";
const SSH_GITHUB = ["git@github.com:", "ssh://git@github.com/", "git+ssh://git@github.com/", "ssh+git://git@github.com/", "ssh://git@ssh.github.com:443/"] as const;
const PUSH_SECTION = "url.https://agent-push@github.com/";

const gitAll = (env: Env, key: string): string[] => {
  const r = run(["git", "config", "--global", "--get-all", key], env);
  return r.code === 0 ? r.stdout.replace(/\n$/, "").split("\n") : [];
};

const isV1Shim = (path: string): boolean => {
  try { return /^#!\/bin\/sh\n# \S+ shim from agent-gh /.test(readFileSync(path, "utf8").slice(0, 80)); }
  catch { return false; }
};

const stripBlock = (text: string, begin: string, end: string): string => {
  let cur = text;
  for (;;) {
    const start = cur.indexOf(begin);
    const stop = start === -1 ? -1 : cur.indexOf(end, start + begin.length);
    if (start === -1 || stop === -1) return cur;
    const before = cur.slice(0, start).replace(/\n+$/, "");
    const after = cur.slice(stop + end.length).replace(/^\n+/, "");
    cur = !before && !after ? "" : !before ? `${after}${after.endsWith("\n") ? "" : "\n"}` : !after ? `${before}\n` : `${before}\n\n${after}`;
  }
};

const hasBlock = (path: string, begin: string, end: string): boolean => {
  if (!existsSync(path)) return false;
  try {
    const text = readFileSync(path, "utf8");
    const start = text.indexOf(begin);
    return start !== -1 && text.indexOf(end, start + begin.length) !== -1;
  } catch { return false; }
};

const instructionFiles = (deps: Deps): string[] => [
  join(deps.home, ".claude", "CLAUDE.md"),
  join(deps.env.CODEX_HOME?.trim() || join(deps.home, ".codex"), "AGENTS.md"),
  join(deps.home, ".config", "opencode", "AGENTS.md"),
  join(deps.home, ".pi", "agent", "AGENTS.md"),
];

const isV1Hook = (h: unknown): boolean =>
  typeof h === "object" && h !== null && typeof (h as { command?: unknown }).command === "string"
  && /agent-gh/.test((h as { command: string }).command) && / session-env$/.test((h as { command: string }).command);

const isV1ClaudeEntry = (entry: unknown): boolean => {
  if (typeof entry !== "object" || entry === null) return false;
  const hooks = (entry as { hooks?: unknown }).hooks;
  return Array.isArray(hooks) && hooks.some(isV1Hook);
};

const readClaudeSettings = (home: string): { path: string; data: Record<string, unknown>; entries: unknown[] } | undefined => {
  const path = join(home, ".claude", "settings.json");
  if (!existsSync(path)) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
    const hooks = (data as Record<string, unknown>).hooks;
    const entries = typeof hooks === "object" && hooks !== null && Array.isArray((hooks as Record<string, unknown>).SessionStart)
      ? ((hooks as Record<string, unknown>).SessionStart as unknown[])
      : [];
    return { path, data: data as Record<string, unknown>, entries };
  } catch { return undefined; }
};

/** Lists retired v1 artifacts still wired on this machine. */
export const v1Leftovers = (deps: Deps): string[] => {
  const found: string[] = [];
  const shimDir = join(deps.home, ".local", "share", "agent-gh", "shims");
  if (["gh", "git"].some((n) => isV1Shim(join(shimDir, n)))) found.push("shims");
  if (RC_FILES.some((f) => hasBlock(join(deps.home, f), RC_BEGIN, RC_END))) found.push("shell rc PATH block");
  if (gitAll(deps.env, "hook.agent-gh-push.command").some((v) => v.includes("agent-gh") && v.includes("pre-push"))) found.push("git hook.agent-gh-push");
  if (gitAll(deps.env, "credential.https://github.com.helper").some((v) => v.includes("agent-gh") && v.includes("credential"))) found.push("git credential helper");
  if (gitAll(deps.env, `${PUSH_SECTION}.pushInsteadOf`).length > 0) found.push("git agent-push pushInsteadOf");
  const claude = readClaudeSettings(deps.home);
  if (claude?.entries.some(isV1ClaudeEntry)) found.push("Claude SessionStart hook");
  if (instructionFiles(deps).some((p) => hasBlock(p, DOC_BEGIN, DOC_END))) found.push("v1 agent instructions");
  return found;
};

/** Removes retired v1 shims, shell PATH blocks, git credential/push/hook config, Claude SessionStart hook, and v1 instructions. */
const cleanupV1 = (deps: Deps): string[] => {
  const removed: string[] = [];
  const shimDir = join(deps.home, ".local", "share", "agent-gh", "shims");
  for (const name of ["gh", "git"]) {
    const p = join(shimDir, name);
    if (isV1Shim(p)) { rmSync(p, { force: true }); removed.push(`${name} shim`); }
  }
  if (existsSync(shimDir)) {
    try { if (readdirSync(shimDir).length === 0) rmSync(shimDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  for (const f of RC_FILES) {
    const p = join(deps.home, f);
    if (!hasBlock(p, RC_BEGIN, RC_END)) continue;
    const before = readFileSync(p, "utf8");
    const stripped = stripBlock(before, RC_BEGIN, RC_END);
    const keepLocalBin = before.includes(".local/bin") && !stripped.includes(".local/bin");
    const next = keepLocalBin
      ? `${stripped ? `${stripped.replace(/\n+$/, "")}\n\n` : ""}export PATH="$HOME/.local/bin:$PATH"\n`
      : stripped;
    writeFileSync(p, next);
    removed.push(`${f} PATH block`);
  }

  if (gitAll(deps.env, "hook.agent-gh-push.command").some((v) => v.includes("agent-gh") && v.includes("pre-push"))) {
    run(["git", "config", "--global", "--remove-section", "hook.agent-gh-push"], deps.env);
    removed.push("global hook.agent-gh-push");
  }

  const v1Creds = gitAll(deps.env, "credential.https://github.com.helper").filter((v) => v.includes("agent-gh") && v.includes("credential"));
  const hadCred = v1Creds.length > 0;
  if (hadCred) {
    for (const v of new Set(v1Creds)) {
      run(["git", "config", "--global", "--fixed-value", "--unset-all", "credential.https://github.com.helper", v], deps.env);
    }
    const kept = gitAll(deps.env, "credential.https://github.com.helper").filter((v) => v !== "");
    if (kept.length === 0) {
      run(["git", "config", "--global", "--unset-all", "credential.https://github.com.helper"], deps.env);
      run(["git", "config", "--global", "--unset-all", "credential.https://github.com.useHttpPath"], deps.env);
    } else {
      run(["git", "config", "--global", "--fixed-value", "--unset-all", "credential.https://github.com.helper", ""], deps.env);
    }
    removed.push(kept.length === 0
      ? "git credential.https://github.com (run `gh auth setup-git` if you push over HTTPS)"
      : "git credential.https://github.com agent-gh helper");
  }

  const hadPush = gitAll(deps.env, `${PUSH_SECTION}.pushInsteadOf`).length > 0;
  if (hadPush) {
    run(["git", "config", "--global", "--remove-section", PUSH_SECTION], deps.env);
    removed.push("git agent-push pushInsteadOf");
  }
  if (hadCred || hadPush) {
    for (const prefix of SSH_GITHUB) {
      run(["git", "config", "--global", "--fixed-value", "--unset-all", "url.https://github.com/.insteadOf", prefix], deps.env);
    }
  }

  const claude = readClaudeSettings(deps.home);
  if (claude && claude.entries.some(isV1ClaudeEntry)) {
    const kept = claude.entries.flatMap((e) => {
      if (!isV1ClaudeEntry(e)) return [e];
      const rest = ((e as { hooks: unknown[] }).hooks).filter((h) => !isV1Hook(h));
      return rest.length > 0 ? [{ ...(e as Record<string, unknown>), hooks: rest }] : [];
    });
    const hooks = { ...(claude.data.hooks as Record<string, unknown>) };
    if (kept.length > 0) hooks.SessionStart = kept; else delete hooks.SessionStart;
    const next = { ...claude.data };
    if (Object.keys(hooks).length > 0) next.hooks = hooks; else delete next.hooks;
    writeFileSync(claude.path, `${JSON.stringify(next, null, 2)}\n`);
    removed.push("Claude SessionStart hook");
  }

  for (const p of instructionFiles(deps)) {
    if (!hasBlock(p, DOC_BEGIN, DOC_END)) continue;
    writeFileSync(p, stripBlock(readFileSync(p, "utf8"), DOC_BEGIN, DOC_END));
    removed.push(`v1 instructions in ${p}`);
  }
  return removed;
};

/** `agent-gh install`: removes retired v1 wiring and sets global git commit-msg hook (git >= 2.53). */
export const install = (deps: Deps): number => {
  for (const item of cleanupV1(deps)) deps.print(`migrated: removed retired v1 ${item}`);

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
  return 0;
};

/** `agent-gh doctor`: checks global commit-msg hook, git author, gh auth, installed reviewers, and v1 leftovers. */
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

  const leftovers = v1Leftovers(deps);
  if (leftovers.length > 0) {
    show("FAIL", "v1 cleanup", `retired v1 config remains (${leftovers.join(", ")}); run \`agent-gh install\``);
  }
  return ok ? 0 : 1;
};
