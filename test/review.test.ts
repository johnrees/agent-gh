import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorsFromCommits,
  DEFAULT_CONFIG,
  prepareFileReview,
  parseReviewConfig,
  parseVerdict,
  pickReviewer,
  review,
  reviewerCommand,
  type ReviewIo,
  spawnCheck,
} from "../src/review.ts";

const makeRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-gh-repo-"));
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" };
  const gitSync = (args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", dir, ...args], { env, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };
  gitSync(["init", "-q", "-b", "main"]);
  gitSync(["config", "user.name", "John"]);
  gitSync(["config", "user.email", "john@example.com"]);
  const commit = (file: string, content: string, message: string) => {
    writeFileSync(join(dir, file), content);
    gitSync(["add", file]);
    gitSync(["commit", "-q", "-m", message]);
    return gitSync(["rev-parse", "HEAD"]);
  };
  const git = async (args: readonly string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: dir, env, stdout: "pipe", stderr: "ignore" });
    return r.exitCode === 0 ? r.stdout.toString().trim() : undefined;
  };
  return { dir, commit, gitSync, git };
};

test("parseReviewConfig parses minimal and legacy configs and refuses invalid fields", () => {
  const cfg = parseReviewConfig(JSON.stringify({
    reviewers: { codex: { model: "gpt-6.2-sol" }, gemini: { model: "gemini-4-neon" } },
    effort: { default: "xhigh", rules: [] },
    checks: ["bun test"],
    status_writer: "actions",
  }));
  expect(cfg.reviewers).toEqual([{ family: "codex", model: "gpt-6.2-sol" }, { family: "gemini", model: "gemini-4-neon" }]);
  expect(cfg.effort).toBe("xhigh");
  expect(() => parseReviewConfig("{")).toThrow("not valid JSON");
  expect(() => parseReviewConfig(JSON.stringify({ reviewers: { kimi: { model: "x" } } }))).toThrow("unknown reviewer kimi");
});

test("pickReviewer, authorsFromCommits, and parseVerdict", () => {
  expect(pickReviewer(DEFAULT_CONFIG, "claude")).toEqual({ family: "codex", model: "gpt-6.2-sol" });
  expect(pickReviewer(DEFAULT_CONFIG, ["claude", "codex"])).toEqual({ family: "gemini", model: "gemini-4-neon" });
  expect(pickReviewer(DEFAULT_CONFIG, undefined, undefined, (f) => f === "claude")).toEqual({ family: "claude", model: "claude-opus-5-5" });
  expect(pickReviewer(DEFAULT_CONFIG, "claude", "codex", () => true, "gpt-6.2-sol")).toEqual({ family: "codex", model: "gpt-6.2-sol" });
  expect(authorsFromCommits("gemini-4-neon\x1dagy\x1e")).toEqual(["gemini"]);
  expect(authorsFromCommits("\x1dagy\x1e")).toEqual(["gemini"]);
  expect(authorsFromCommits("gemini-4-neon\x1dagy\x1eclaude-opus-5-5\x1dclaude\x1e")).toEqual(["gemini", "claude"]);
  expect(parseVerdict("VERDICT: approve\n\nNo defects found.")).toBe("approve");
  expect(parseVerdict("VERDICT: changes_requested\n- P1 bug")).toBe("changes_requested");
  expect(parseVerdict("VERDICT: changes_requested\n\nAfter fixing X:\nVERDICT: approve")).toBe("changes_requested");
  expect(parseVerdict("No verdict header")).toBe("changes_requested");
});

test("reviewerCommand is strictly read-only for codex, claude, and hardened agy (never --agent)", () => {
  expect(reviewerCommand({ family: "codex", model: "gpt-6.2-sol" }, "high", "out.md", "p").command).toContain("read-only");
  const claude = reviewerCommand({ family: "claude", model: "claude-opus-5-5" }, "high", "out.md", "p");
  expect(claude.command[claude.command.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
  expect(claude.command).toContain("--strict-mcp-config");
  expect(claude.stdin).toContain(".agent-gh-review/prompt.md");
  const gemini = reviewerCommand({ family: "gemini", model: "gemini-4-neon" }, "xhigh", "out.md", "p");
  expect(gemini.command).not.toContain("--agent");
  expect(gemini.command[gemini.command.indexOf("--settings") + 1]).toBe(
    '{"permissions":{"allow":[],"deny":["command(*)","write_file(*)","mcp(*)","read_url(*)","execute_url(*)"]},"allowNonWorkspaceAccess":false}',
  );
  expect(gemini.stdin).toBe("");
});

test("prepareFileReview strips customizations, relocates root rule files, and blocks symlink traversal", async () => {
  const repo = makeRepo();
  const base = repo.commit("a.txt", "a\n", "first");
  mkdirSync(join(repo.dir, ".agents"));
  writeFileSync(join(repo.dir, ".agents", "hooks.json"), "{}\n");
  writeFileSync(join(repo.dir, "AGENTS.md"), "Repo rules\n@[x](/etc/passwd)\n");
  writeFileSync(join(repo.dir, "GEMINI.md"), "Gemini rule\n");
  repo.gitSync(["add", ".agents", "AGENTS.md", "GEMINI.md"]);
  const head = repo.commit("a.txt", "b\n", "second");

  await prepareFileReview({ git: repo.git }, repo.dir, "PROMPT", base, head, "gemini");
  expect(existsSync(join(repo.dir, ".agents"))).toBe(false);
  expect(existsSync(join(repo.dir, "AGENTS.md"))).toBe(false);
  expect(existsSync(join(repo.dir, "GEMINI.md"))).toBe(false);
  const dir = join(repo.dir, ".agent-gh-review");
  expect(readFileSync(join(dir, "repo-AGENTS.md"), "utf8")).toContain("Repo rules");
  expect(readFileSync(join(dir, "diff.patch"), "utf8")).toContain("+b");

  const outside = mkdtempSync(join(tmpdir(), "agent-gh-outside-"));
  const secret = join(outside, "secret.txt");
  writeFileSync(secret, "SECRET\n");
  rmSync(dir, { recursive: true });
  symlinkSync(outside, dir);
  symlinkSync(secret, join(repo.dir, "AGENTS.md"));
  await prepareFileReview({ git: repo.git }, repo.dir, "AGAIN", base, head, "gemini");
  expect(readdirSync(outside)).toEqual(["secret.txt"]);
  expect(existsSync(join(dir, "repo-AGENTS.md"))).toBe(false);
});

test("review posts a commit-pinned comment, blocks --base when posting, ignores untrusted HEAD config, handles HEAD~N, and cleans temp dirs", async () => {
  const repo = makeRepo();
  const base = repo.commit("a.txt", "one\n", "base");
  repo.gitSync(["checkout", "-q", "-b", "feat"]);
  const head = repo.commit("a.txt", "one\ntwo\n", "add two\n\nAgent-Harness: claude\nAgent-Model: claude-opus-5-5");

  const posted: { args: readonly string[]; body: string }[] = [];
  const ran: { cmd: readonly string[]; prepared?: string }[] = [];
  const temps: string[] = [];
  let stdout = "";

  const io: ReviewIo = {
    env: { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1" },
    git: async (args) => {
      if (args[0] === "fetch") return "";
      if (args[0] === "rev-parse" && args[1]?.startsWith("refs/agent-gh/base-")) return base;
      if (args[0] === "update-ref") return "";
      return repo.git(args);
    },
    available: () => true,
    gh: async (args, stdin) => {
      if (args[0] === "pr" && args[1] === "view") {
        return { code: 0, stdout: JSON.stringify({ number: 5, title: "Add two", body: "Closes #1", state: "OPEN", url: "https://github.com/johnrees/widget/pull/5", baseRefName: "main", headRefOid: head, closingIssuesReferences: [{ number: 1, url: "https://github.com/johnrees/widget/issues/1" }] }), stderr: "" };
      }
      if (args[0] === "issue" && args[1] === "view") {
        return { code: 0, stdout: JSON.stringify({ number: 1, title: "Need two", body: "Please add two." }), stderr: "" };
      }
      if (args[0] === "api" && args[3] === "repos/johnrees/widget/pulls/5/reviews") {
        posted.push({ args, body: stdin ?? "" });
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
    runCheck: async () => ({ code: 0, output: "ok\n", timedOut: false }),
    runReviewer: async (cmd, _stdin, cwd) => {
      const p = join(cwd, ".agent-gh-review", "prompt.md");
      ran.push({ cmd, ...(existsSync(p) ? { prepared: readFileSync(p, "utf8") } : {}) });
      const text = "VERDICT: approve\n\nNo blocking defects found.\n";
      const o = cmd.indexOf("-o");
      if (o !== -1) writeFileSync(cmd[o + 1] as string, text);
      return { code: 0, stdout: o === -1 ? text : "", stderr: "" };
    },
    readFile: (p) => readFileSync(p, "utf8"),
    tempDir: () => { const d = mkdtempSync(join(tmpdir(), "agent-gh-t-")); temps.push(d); return d; },
    print: () => {},
    out: (t) => { stdout += t; },
  };

  await expect(review(io, { base: "main", post: true })).rejects.toThrow("--base cannot be used when posting");
  expect(await review(io, { post: true })).toBe(0);
  expect(ran[0]?.cmd[0]).toBe("codex");
  expect(posted).toHaveLength(1);
  const payload = JSON.parse(posted[0]?.body ?? "{}") as { commit_id?: string; event?: string; body?: string };
  expect(payload.commit_id).toBe(head);
  expect(payload.event).toBe("COMMENT");
  expect(payload.body).toContain("Approved");
  expect(stdout).toContain("VERDICT: approve");
  expect(temps.every((d) => !existsSync(d))).toBe(true);

  // Untrusted HEAD config checks never run (even with checks enabled); HEAD~N works with --no-post and gemini reviewer.
  let checksRan = false;
  const ioCheckSpy: ReviewIo = { ...io, runCheck: async () => { checksRan = true; return { code: 42, output: "should not run", timedOut: false }; } };
  mkdirSync(join(repo.dir, ".github"), { recursive: true });
  writeFileSync(join(repo.dir, ".github", "agent-review.json"), JSON.stringify({ checks: ["exit 42"] }));
  repo.gitSync(["add", ".github/agent-review.json"]);
  repo.gitSync(["commit", "-q", "-m", "untrusted config"]);
  stdout = "";
  expect(await review(ioCheckSpy, { base: "HEAD~2", reviewer: "gemini", post: false })).toBe(0);
  expect(checksRan).toBe(false);
  expect(ran[1]?.cmd[0]).toBe("agy");
  expect(ran[1]?.prepared).toContain(".agent-gh-review/diff.patch");
  expect(posted).toHaveLength(1);
  const changedHead = { ...io, runReviewer: async (...args: Parameters<ReviewIo["runReviewer"]>) => {
    repo.commit("a.txt", "new work", "concurrent commit");
    return io.runReviewer(...args);
  } };
  await expect(review(changedHead)).rejects.toThrow("HEAD changed during review");
  expect(temps.every((d) => !existsSync(d))).toBe(true);
});

test("review falls back to SSH on pr.repo (never origin), uses an isolated fetch ref, includes merge authors, and uses captured head SHA", async () => {
  const repo = makeRepo();
  const base = repo.commit("a.txt", "one\n", "base");
  repo.gitSync(["checkout", "-q", "-b", "feat"]);
  const head = repo.commit("a.txt", "two\n", "change");

  const gitCalls: readonly string[][] = [];
  const io: ReviewIo = {
    env: {},
    git: async (args) => {
      (gitCalls as string[][]).push([...args]);
      if (args[0] === "fetch") return args[3] === "git@github.com:johnrees/private.git" ? "" : undefined;
      if (args[0] === "rev-parse" && args[1]?.startsWith("refs/agent-gh/base-")) return base;
      if (args[0] === "update-ref") return "";
      return repo.git(args);
    },
    available: () => true,
    gh: async (args) => args[0] === "pr" && args[1] === "view"
      ? { code: 0, stdout: JSON.stringify({ number: 7, title: "SSH", body: "", state: "OPEN", url: "https://github.com/johnrees/private/pull/7", baseRefName: "main", headRefOid: head, closingIssuesReferences: [] }), stderr: "" }
      : { code: 0, stdout: "", stderr: "" },
    runCheck: async () => ({ code: 0, output: "", timedOut: false }),
    runReviewer: async (cmd) => {
      const text = "VERDICT: approve\n";
      const o = cmd.indexOf("-o");
      if (o !== -1) writeFileSync(cmd[o + 1] as string, text);
      return { code: 0, stdout: o === -1 ? text : "", stderr: "" };
    },
    readFile: (p) => readFileSync(p, "utf8"),
    tempDir: () => mkdtempSync(join(tmpdir(), "agent-gh-t-")),
    print: () => {},
    out: () => {},
  };

  expect(await review(io, { pr: 7 })).toBe(0);
  const fetches = gitCalls.filter((c) => c[0] === "fetch");
  expect(fetches.map((c) => c[3])).toEqual(["https://github.com/johnrees/private.git", "git@github.com:johnrees/private.git"]);
  expect(fetches[0]?.[4]).toMatch(/^\+refs\/heads\/main:refs\/agent-gh\/base-/);
  expect(gitCalls.some((c) => c[0] === "update-ref" && c[1] === "-d" && c[2]?.startsWith("refs/agent-gh/base-"))).toBe(true);
  expect(gitCalls.filter((c) => c[0] === "log").every((c) => !c.includes("--no-merges"))).toBe(true);
  const mergeBases = gitCalls.filter((c) => c[0] === "merge-base");
  expect(mergeBases).toEqual([["merge-base", head, base]]);
  const shows = gitCalls.filter((c) => c[0] === "show");
  expect(shows).toEqual([["show", `${base}:.github/agent-review.json`]]);
});

test("spawnCheck exits cleanly when a check leaves a background child holding stdout open", async () => {
  const res = await spawnCheck("(sleep 30 &) && echo done", mkdtempSync(join(tmpdir(), "agent-gh-chk-")), {}, 5000);
  expect(res.code).toBe(0);
  expect(res.timedOut).toBe(false);
  expect(res.output).toContain("done");
});

const makeCliRepo = () => {
  const repo = makeRepo();
  mkdirSync(join(repo.dir, ".github"));
  const script = (bin: string, body: string) => writeFileSync(join(repo.dir, bin), `#!/bin/sh\nset -e\n${body}\n`, { mode: 0o755 });
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/main.ts"), ...args], {
    cwd: join(repo.dir, ".github"),
    env: {
      HOME: repo.dir, PATH: `${repo.dir}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: "1",
      ANTHROPIC_API_KEY: "fake", OPENAI_API_KEY: "fake", CODEX_API_KEY: "fake",
      GEMINI_API_KEY: "fake", GOOGLE_API_KEY: "fake", GOOGLE_GENAI_USE_VERTEXAI: "1",
    },
    stdout: "pipe", stderr: "pipe",
  });
  return { repo, script, run };
};

test("local reviews skip GitHub, strip API overrides and require account logins", () => {
  const { repo, script, run } = makeCliRepo();
  try {
    const checks = [
      'test -z "$ANTHROPIC_API_KEY$OPENAI_API_KEY$CODEX_API_KEY$GEMINI_API_KEY$GOOGLE_API_KEY$GOOGLE_GENAI_USE_VERTEXAI"',
      'touch "$HOME/checked"',
    ];
    writeFileSync(join(repo.dir, ".github/agent-review.json"), JSON.stringify({ checks }));
    repo.gitSync(["config", "diff.relative", "true"]);
    repo.gitSync(["add", ".github"]);
    repo.commit("a.txt", "one\n", "base");
    repo.gitSync(["checkout", "-q", "-b", "feat"]);
    script("gh", "touch \"$HOME/gh-called\"");
    expect(run("review", "--help").stdout.toString()).toContain("agent-gh review");
    expect(run("sweep", "-h").stdout.toString()).toContain("agent-gh sweep");
    expect(run("sweep").stderr.toString()).toContain("no committed changes");

    repo.commit("a.txt", "two\n", "feature\n\nAgent-Harness: codex");
    script("claude", `
      test -z "$ANTHROPIC_API_KEY"
      case "$*" in
        *"auth status"*) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}' ;;
        *) grep -q '^+two' .agent-gh-review/diff.patch
           grep -q 'feature' .agent-gh-review/log.txt
           echo 'VERDICT: approve' ;;
      esac`);
    expect(run("sweep").stdout.toString()).toBe("VERDICT: approve\n");
    expect(existsSync(join(repo.dir, "checked"))).toBe(false);
    expect(run("review").exitCode).toBe(0);
    expect(run("sweep", "--post").exitCode).toBe(1);
    expect(run("review", "--post", "--no-post").exitCode).toBe(1);
    expect(existsSync(join(repo.dir, "checked"))).toBe(true);
    script("claude", `echo '{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}'`);
    expect(run("sweep").stderr.toString()).toContain("claude.ai login");

    script("claude", "echo malformed");
    expect(run("sweep").stderr.toString()).toContain("claude.ai login");
    script("codex", "echo 'Logged in using an API key' >&2");
    expect(run("sweep", "--reviewer", "codex").stderr.toString()).toContain("ChatGPT login");
    script("codex", `
      test -z "$OPENAI_API_KEY$CODEX_API_KEY"
      if [ "$1" = login ]; then echo "Logged in using ChatGPT" >&2; exit 0; fi
      while [ "$1" != -o ]; do shift; done
      echo 'VERDICT: approve' > "$2"`);
    expect(run("sweep", "--reviewer", "codex").stdout.toString()).toBe("VERDICT: approve\n");
    repo.commit("a.txt", "one\n", "revert");
    expect(run("sweep").stderr.toString()).toContain("no committed changes");
    expect(existsSync(join(repo.dir, "gh-called"))).toBe(false);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("Gemini checks Google OAuth before reviewing a submodule-only change hidden by Git", () => {
  const { repo, script, run } = makeCliRepo();
  try {
    const v1 = repo.commit("a.txt", "one", "first");
    const v2 = repo.commit("a.txt", "two", "second");
    repo.gitSync(["update-index", "--add", "--cacheinfo", `160000,${v1},lib`]);
    repo.commit(".gitmodules", '[submodule "lib"]\npath = lib\nurl = ./lib.git\nignore = all\n', "base");
    repo.gitSync(["checkout", "-q", "-b", "feat"]);
    repo.gitSync(["update-index", "--cacheinfo", `160000,${v2},lib`]);
    repo.gitSync(["commit", "-qm", "upgrade lib"]);
    expect(repo.gitSync(["diff", "main", "HEAD"])).toBe("");

    const sweep = () => run("sweep", "--reviewer", "gemini");
    const agy = (status: string) => script("agy", `
      test -z "$GEMINI_API_KEY$GOOGLE_API_KEY$GOOGLE_GENAI_USE_VERTEXAI"
      if [ "$*" = "login --status" ]; then ${status}; exit 0; fi
      touch "$HOME/reviewed"
      grep -q '^+Subproject commit ${v2}' .agent-gh-review/diff.patch
      echo 'VERDICT: approve'`);
    agy("echo 'Signed in as test@example.com (API key).'");
    expect(sweep().stderr.toString()).toContain("Google OAuth login");
    agy("echo 'Signed in as test@example.com (Google OAuth).'; exit 1");
    expect(sweep().stderr.toString()).toContain("Google OAuth login");
    expect(existsSync(join(repo.dir, "reviewed"))).toBe(false);
    agy("echo 'Signed in as test@example.com (Google OAuth).'");
    expect(sweep().exitCode).toBe(0);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("Git errors cannot silently skip configured checks or author detection", () => {
  const { repo, script, run } = makeCliRepo();
  try {
    const beforeConfig = repo.commit("a.txt", "initial", "initial");
    repo.commit(".github/agent-review.json", '{"checks":["exit 42"]}', "base");
    repo.gitSync(["checkout", "-q", "-b", "feat"]);
    repo.commit("a.txt", "change", "feature");
    script("claude", 'touch "$HOME/reviewer-called"');
    repo.gitSync(["config", "diff.algorithm", "invalid"]);
    expect(run("review").stderr.toString()).toContain("could not read .github/agent-review.json");
    expect(run("review", "--base", beforeConfig).stderr.toString()).toContain("could not read commit authors");
    expect(run("review", "--base", "HEAD").stderr.toString()).toContain("no committed changes");
    expect(existsSync(join(repo.dir, "reviewer-called"))).toBe(false);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});
