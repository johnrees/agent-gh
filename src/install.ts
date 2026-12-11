import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type { Env } from "./identity.ts";

const BEGIN = "<!-- >>> agent-gh >>> -->";
const END = "<!-- <<< agent-gh <<< -->";

export const instructionsBlock = (): string =>
  [
    BEGIN,
    "## GitHub & Reviews (managed by `agent-gh install`)",
    "",
    "- Run plain `gh` and `git`; do not ask for `gh auth login` or try to bypass GitHub branch/tag rulesets.",
    "- Commit with plain `git commit` (a global `commit-msg` hook adds `Agent-*` trailers automatically).",
    "- Before marking a pull request ready (or pushing final changes), run `agent-gh review` (or `agent-gh sweep` for a quick diff check) to run local checks and get a cross-model review.",
    END,
  ].join("\n");

const withInstructions = (text: string, block: string): string => {
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start !== -1 && end > start) return `${text.slice(0, start)}${block}${text.slice(end + END.length)}`;
  return `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${text === "" ? "" : "\n"}${block}\n`;
};

const writeAtomic = (path: string, content: string): void => {
  const target = existsSync(path) && lstatSync(path).isSymbolicLink() ? realpathSync(path) : path;
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o644;
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.agent-gh-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmp, content, { mode, flag: "wx" });
  renameSync(tmp, target);
};

/** Global instruction files for harnesses that have run on this machine. */
export const instructionFiles = (home: string, env: Env = {}): string[] => {
  const codex = env.CODEX_HOME?.trim() || join(home, ".codex");
  return [
    [join(home, ".claude"), join(home, ".claude", "CLAUDE.md")],
    [codex, join(codex, "AGENTS.md")],
    [join(home, ".config/opencode"), join(home, ".config/opencode", "AGENTS.md")],
    [join(home, ".pi/agent"), join(home, ".pi/agent", "AGENTS.md")],
    [join(home, ".gemini/antigravity-cli"), join(home, ".gemini", "AGENTS.md")],
  ]
    .filter(([dir]) => existsSync(dir as string))
    .map(([, file]) => file as string);
};

export const installInstructions = (home: string, env: Env = {}): string[] => {
  const files = instructionFiles(home, env);
  const block = instructionsBlock();
  for (const file of files) {
    const prev = existsSync(file) ? readFileSync(file, "utf8") : "";
    const next = withInstructions(prev, block);
    if (next !== prev) writeAtomic(file, next);
  }
  return files;
};

export const staleInstructions = (home: string, env: Env = {}): string[] =>
  instructionFiles(home, env).filter((file) => !existsSync(file) || !readFileSync(file, "utf8").includes(instructionsBlock()));

export const supportsConfigHooks = (versionText: string): boolean => {
  const match = /git version (\d+)\.(\d+)/.exec(versionText);
  if (match === null) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 2 || (major === 2 && minor >= 53);
};

const run = (cmd: string[], env: Env): { readonly code: number; readonly stdout: string; readonly stderr: string } => {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
  try {
    const res = Bun.spawnSync(cmd, { env: clean, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return { code: res.exitCode ?? 1, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
  } catch {
    return { code: 127, stdout: "", stderr: "" };
  }
};

export type InstallDeps = {
  readonly home: string;
  readonly agentGh: string;
  readonly env: Env;
  readonly print: (line: string) => void;
};

const hookCommand = (agentGh: string): string =>
  `${/\s/.test(agentGh) ? `'${agentGh.replace(/'/g, `'\\''`)}'` : agentGh} commit-msg`;

/** `agent-gh install`: configures global commit-msg hook (git >= 2.53) and harness instructions. */
export const install = (deps: InstallDeps): number => {
  const version = run(["git", "--version"], deps.env).stdout.trim();
  if (supportsConfigHooks(version)) {
    const cmd = hookCommand(deps.agentGh);
    const a = run(["git", "config", "--global", "hook.agent-gh.event", "commit-msg"], deps.env);
    const b = run(["git", "config", "--global", "hook.agent-gh.command", cmd], deps.env);
    if (a.code !== 0 || b.code !== 0) {
      deps.print("agent-gh install: failed to set global git hook.agent-gh.*");
      return 1;
    }
    deps.print(`commit-msg hook: global hook.agent-gh.command = ${cmd}`);
  } else {
    deps.print(`commit-msg hook: ${version || "git"} is older than 2.53; use .githooks/commit-msg in repos or upgrade git`);
  }

  const files = installInstructions(deps.home, deps.env);
  deps.print(files.length > 0 ? `instructions: updated ${files.join(", ")}` : "instructions: no harness directories found yet");

  const legacyShim = join(deps.home, ".local", "share", "agent-gh", "shims", "gh");
  if (existsSync(legacyShim)) {
    deps.print(`note: legacy v1 gh shim still exists at ${legacyShim}; remove ~/.local/share/agent-gh/shims if you migrated to a bot collaborator login`);
  }
  return 0;
};

/** `agent-gh doctor`: checks git hook, git author, gh auth, available reviewers, and instructions. */
export const doctor = (deps: InstallDeps): number => {
  let ok = true;
  const line = (state: "ok  " | "FAIL" | "note", name: string, detail: string) => {
    if (state === "FAIL") ok = false;
    deps.print(`${state} ${name}: ${detail}`);
  };

  const version = run(["git", "--version"], deps.env).stdout.trim();
  if (supportsConfigHooks(version)) {
    const ev = run(["git", "config", "--global", "--get", "hook.agent-gh.event"], deps.env).stdout.trim();
    const cmd = run(["git", "config", "--global", "--get", "hook.agent-gh.command"], deps.env).stdout.trim();
    const good = ev === "commit-msg" && cmd.includes("commit-msg");
    line(good ? "ok  " : "FAIL", "commit hook", good ? cmd : "not set; run `agent-gh install`");
  } else {
    line("note", "commit hook", `${version || "git"} has no config-based hooks (< 2.53)`);
  }

  const ident = run(["git", "var", "GIT_AUTHOR_IDENT"], deps.env);
  const author = ident.code === 0 ? ident.stdout.trim().split(">")[0] + ">" : "";
  line(ident.code === 0 ? "ok  " : "FAIL", "git author", ident.code === 0 ? author : "unset; configure git user.name and user.email");

  const gh = run(["gh", "auth", "status"], deps.env);
  const account = /Logged in to github\.com account (\S+)/.exec(`${gh.stdout}\n${gh.stderr}`)?.[1];
  line(gh.code === 0 ? "ok  " : "note", "gh auth", gh.code === 0 ? (account ? `logged in as ${account}` : "logged in") : "not logged in (run `gh auth login` for PR posting)");

  const found = (["codex", "claude", "agy"] as const).filter((bin) => Bun.which(bin) !== null);
  line(found.length > 0 ? "ok  " : "FAIL", "reviewers", found.length > 0 ? found.join(", ") : "none of codex, claude, agy found on PATH");

  const files = instructionFiles(deps.home, deps.env);
  if (files.length > 0) {
    const stale = staleInstructions(deps.home, deps.env);
    line(stale.length === 0 ? "ok  " : "FAIL", "instructions", stale.length === 0 ? files.join(", ") : `stale in ${stale.join(", ")}; run \`agent-gh install\``);
  }

  const legacyShim = join(deps.home, ".local", "share", "agent-gh", "shims", "gh");
  if (existsSync(legacyShim)) {
    line("note", "legacy shim", `${legacyShim} exists from v1`);
  }
  return ok ? 0 : 1;
};
