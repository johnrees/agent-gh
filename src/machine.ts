import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHookState, instructionFiles, pathOwner, staleInstructions } from "./agents.ts";
import { isConfigured, ORCHESTRATOR, READ_APP } from "./config.ts";
import { familyNames } from "./family.ts";
import type { Api } from "./github.ts";
import { loginUsable } from "./login.ts";
import { agentMachineGit, commitHook, configHooks, findReal, gitVersion, holds, isShim, machineAuthor, personalGhLogin, readMachine, type ShimDeps } from "./shims.ts";

export const RERUN = "rerun the install line";

/** What GitHub tells this machine's SSH keys: one logs in, none does, or no answer. */
export type SshAnswer = "authenticates" | "refused" | "unknown";

/**
 * Asks GitHub whether any SSH key here logs in, without a terminal. On an
 * agent machine one that does could push over SSH, which no URL rule can
 * route through agent-gh (an ssh Host alias, a spelling git does not match).
 */
export const sshToGitHub = (): SshAnswer => {
  try {
    const options = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "StrictHostKeyChecking=accept-new"];
    const result = Bun.spawnSync(["ssh", ...options, "git@github.com"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 15_000 });
    const said = `${result.stdout.toString()}${result.stderr.toString()}`;
    if (said.includes("successfully authenticated")) return "authenticates";
    return said.includes("Permission denied") ? "refused" : "unknown";
  } catch {
    return "unknown";
  }
};

/**
 * Why the shim is not first, and the fix. A version manager's activation
 * (mise, asdf) runs again at every prompt and puts its own directories back
 * first, so a new shell does not help; agents get the shim from their hook,
 * and a person's shell needs the tool's gh out of the way.
 */
export const shimAdvice = (gh: string | undefined): string => {
  if (gh === undefined) return `no gh on PATH; install gh, then ${RERUN}`;
  const owner = pathOwner(gh);
  if (owner === undefined) return `${gh} comes first, not the shim; open a new shell, or ${RERUN}`;
  return `${gh} comes first, not the shim: ${owner} puts its directories ahead of the startup files' PATH. Agents with a hook still get the shim; for other shells, install gh outside ${owner} or load ${owner} before the agent-gh block, then open a new shell`;
};

type Line = { readonly state: "ok" | "FAIL" | "note"; readonly name: string; readonly detail: string };

/** Probe refresh writes without reading credentials or touching a live token lock. */
export const tokenStorageCheck = (dir: string): Line => {
  let probe: string | undefined;
  try {
    probe = mkdtempSync(join(dir, ".agent-gh-doctor-"));
    writeFileSync(join(probe, "lock"), "probe", { flag: "wx", mode: 0o600 });
    writeFileSync(join(probe, "token"), "old", { mode: 0o600 });
    renameSync(join(probe, "lock"), join(probe, "token"));
    rmSync(probe, { recursive: true });
    probe = undefined;
    return { state: "ok", name: "token refresh storage", detail: `${dir}: lock creation and atomic replacement work in this process` };
  } catch (error) {
    if (probe === undefined && typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return { state: "FAIL", name: "token refresh storage", detail: `${dir}: directory is missing; rerun the install line to set up logins` };
    }
    return { state: "FAIL", name: "token refresh storage", detail: `${dir}: refresh writes failed; check sandbox and filesystem permissions, not the GitHub login` };
  } finally {
    if (probe !== undefined) {
      try { rmSync(probe, { recursive: true, force: true }); } catch { /* The failed probe reports cleanup denial too. */ }
    }
  }
};

/** The newest release's tag, or undefined when GitHub does not say (a private repository, or offline). */
export const latestRelease = async (api: Api, repo: string): Promise<string | undefined> => {
  try {
    const response = await fetch(`${api.base}/repos/${repo}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "agent-gh" },
      redirect: "error",
      signal: AbortSignal.timeout(api.timeoutMs),
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    const tag = typeof body === "object" && body !== null ? (body as Record<string, unknown>).tag_name : undefined;
    return typeof tag === "string" ? tag : undefined;
  } catch {
    return undefined;
  }
};

/**
 * `agent-gh doctor --machine`: whether this machine is set up so agents use
 * agent-gh for everything. Every failing line names its fix, which is almost
 * always the install line. Exit 0 only with no failure.
 */
export const machineDoctor = async (
  deps: ShimDeps & { readonly version: string; readonly latest: () => Promise<string | undefined>; readonly ssh: () => SshAnswer },
): Promise<Line[]> => {
  const lines: Line[] = [];
  const add = (state: Line["state"], name: string, detail: string) => lines.push({ state, name, detail });
  const machine = readMachine(deps.configDir);

  if (deps.version === "dev") add("note", "agent-gh", "a local build, not a release");
  else {
    const latest = await deps.latest();
    if (latest === undefined) add("note", "agent-gh", `${deps.version}; the latest release is unknown (a private repository, or GitHub unreachable)`);
    else if (latest === deps.version) add("ok", "agent-gh", `${deps.version}, the latest release`);
    else add("FAIL", "agent-gh", `${deps.version}, and ${latest} is out; ${RERUN}`);
  }

  const gitleaks = findReal("gitleaks", deps.env.PATH, deps.shims);
  add(gitleaks === undefined ? "FAIL" : "ok", "gitleaks", gitleaks ?? `missing; ${RERUN}`);

  const families = machine.families ?? familyNames().filter((family) => isConfigured(deps.configDir, family, deps.registry));
  for (const family of families) {
    // A family saved in machine.json that agent-gh no longer has, as glm became gemini.
    if (!familyNames().includes(family)) {
      add("FAIL", `login ${family}`, `agent-gh has no ${family} family now; rerun the install line with AGENT_GH_FAMILIES naming current families (${familyNames().join(", ")})`);
      continue;
    }
    const usable = loginUsable(deps.configDir, family, deps.nowSeconds());
    add(usable ? "ok" : "FAIL", `login ${family}`, usable ? "usable" : `not logged in; ${RERUN} (or \`agent-gh login ${family}\`)`);
  }
  if (!isConfigured(deps.configDir, READ_APP, deps.registry)) {
    add(machine.agent_machine ? "FAIL" : "note", "login read", "the read App does not exist yet; run `agent-gh setup read` where you create Apps and commit its registry entry");
  } else {
    const usable = loginUsable(deps.configDir, READ_APP, deps.nowSeconds());
    add(usable ? "ok" : machine.agent_machine ? "FAIL" : "note", "login read", usable ? "usable" : `not logged in; ${RERUN} (or \`agent-gh login read\`)`);
  }

  lines.push(tokenStorageCheck(deps.configDir));

  // Only a machine that runs orchestrator sessions logs in to it, so a missing login is a note.
  if (isConfigured(deps.configDir, ORCHESTRATOR, deps.registry)) {
    const usable = loginUsable(deps.configDir, ORCHESTRATOR, deps.nowSeconds());
    add(usable ? "ok" : "note", `login ${ORCHESTRATOR}`, usable ? "usable: `agent-gh waive` posts delegated review waivers from here" : `not logged in; \`agent-gh login ${ORCHESTRATOR}\` where you run orchestrator sessions`);
  }
  const gh = findReal("gh", deps.env.PATH, "");
  const shimmed = gh !== undefined && gh.startsWith(`${deps.shims}/`);
  add(shimmed ? "ok" : "FAIL", "gh shim", shimmed ? `${gh} is first on PATH` : shimAdvice(gh));
  if (!configHooks(deps)) {
    add("note", "commit hook", `${gitVersion(deps)} has no config-based hooks: only repositories with agent-gh's commit-msg hook credit agent sessions; install a newer git (on macOS, Homebrew's), then ${RERUN}`);
    add("note", "push hook", `${gitVersion(deps)} has no config-based hooks: only repositories with agent-gh's pre-push hook hold agent sessions' pushes; install a newer git, then ${RERUN}`);
  } else {
    // commitHook holds both global hooks; each is checked by its own keys.
    const set = (prefix: string) => commitHook(deps.agentGh).filter((setting) => setting.key.startsWith(prefix)).every((setting) => holds(deps, setting));
    const credited = set("hook.agent-gh.");
    add(
      credited ? "ok" : "FAIL",
      "commit hook",
      credited ? "a global commit-msg hook credits an agent session's commits in every repository" : `not set; ${RERUN}`,
    );
    const held = set("hook.agent-gh-push.");
    add(
      held ? "ok" : "FAIL",
      "push hook",
      held ? "a global pre-push hook holds an agent session's pushes to a branch whose rules require checks" : `not set; ${RERUN}`,
    );
  }
  const { author, person } = machineAuthor(deps);
  const identity = "`git config --global user.name <your GitHub login>` and `git config --global user.email <id>+<login>@users.noreply.github.com`";
  add(
    person ? "ok" : "FAIL",
    "git author",
    person ? author : author === "" ? `none, so commits fail; run ${identity}` : `${author} is an App's, not yours; run ${identity}`,
  );
  const hook = claudeHookState(deps.home, deps.agentGh);
  if (hook !== "absent") {
    add(
      hook === "ok" ? "ok" : "FAIL",
      "claude hook",
      hook === "ok"
        ? "a SessionStart hook puts the shim first on PATH in Claude Code"
        : `${hook === "stale" ? "names another agent-gh" : "missing"} from ~/.claude/settings.json; ${RERUN}`,
    );
  }
  const stale = staleInstructions(deps.home, deps.env);
  if (instructionFiles(deps.home, deps.env).length > 0) add(stale.length === 0 ? "ok" : "FAIL", "agent instructions", stale.length === 0 ? "each harness's global instructions say how to reach GitHub" : `missing or out of date in ${stale.join(", ")}; ${RERUN}`);
  const git = join(deps.shims, "git");
  if (existsSync(git) && isShim(git)) add("FAIL", "git shim", `${git} is left from an older agent-gh; ${RERUN}`);

  if (machine.agent_machine) {
    const wrong = agentMachineGit(deps.agentGh)
      .filter((setting) => !holds(deps, setting))
      .map((setting) => setting.key);
    add(
      wrong.length === 0 ? "ok" : "FAIL",
      "git credentials",
      wrong.length === 0
        ? "an agent session uses its family App where installed, and anyone else the read App"
        : `not as install-shims sets them: ${wrong.join(", ")}; ${RERUN} with --agent-machine`,
    );
    const ssh = deps.ssh();
    add(
      ssh === "authenticates" ? "FAIL" : ssh === "refused" ? "ok" : "note",
      "ssh",
      ssh === "authenticates"
        ? "a key here logs in to GitHub, and SSH can push without agent-gh; remove it from this machine or from your GitHub account"
        : ssh === "refused" ? "no key here logs in to GitHub" : "GitHub did not answer over SSH",
    );
    const personal = personalGhLogin(deps);
    add(personal ? "FAIL" : "ok", "gh login", personal ? "gh holds your personal login; run `gh auth logout --hostname github.com`" : "no personal login");
  }
  return lines;
};

export const formatLine = (line: Line): string => `${line.state === "ok" ? "ok  " : line.state} ${line.name}: ${line.detail}`;
