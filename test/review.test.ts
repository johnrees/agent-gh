import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorFromCommits,
  DEFAULT_CONFIG,
  diffLines,
  fullCommand,
  geminiWorkspace,
  parseAnswer,
  parseReviewConfig,
  pickReviewer,
  review,
  REVIEW_SCHEMA,
  type ReviewIo,
  spawnCheck,
  sweep,
  sweepCommand,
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

test("parseReviewConfig supports minimal config, legacy v1 keys, and refuses invalid fields", () => {
  const cfg = parseReviewConfig(JSON.stringify({
    reviewers: { codex: { model: "gpt-6.2-sol" }, gemini: { model: "gemini-4-neon" } },
    effort: { default: "xhigh", rules: [] },
    checks: ["bun test"],
    status_writer: "actions",
    waiver_label: "review-waived",
  }));
  expect(cfg.reviewers).toEqual([
    { family: "codex", model: "gpt-6.2-sol" },
    { family: "gemini", model: "gemini-4-neon" },
  ]);
  expect(cfg.effort).toBe("xhigh");
  expect(cfg.checks).toEqual(["bun test"]);
  expect(() => parseReviewConfig("{")).toThrow("not valid JSON");
  expect(() => parseReviewConfig(JSON.stringify({ reviewers: { kimi: { model: "x" } } }))).toThrow("use codex, claude, gemini");
  expect(() => parseReviewConfig(JSON.stringify({ effort: "huge" }))).toThrow("effort must be one of");
});

test("pickReviewer selects first installed other family, honors --reviewer and --model", () => {
  expect(pickReviewer(DEFAULT_CONFIG, "claude")).toEqual({ family: "codex", model: "gpt-6.2-sol" });
  expect(pickReviewer(DEFAULT_CONFIG, "codex")).toEqual({ family: "claude", model: "claude-opus-5-5" });
  expect(pickReviewer(DEFAULT_CONFIG, "gemini")).toEqual({ family: "codex", model: "gpt-6.2-sol" });
  expect(pickReviewer(DEFAULT_CONFIG, "claude", "gemini")).toEqual({ family: "gemini", model: "gemini-4-neon" });
  expect(pickReviewer(DEFAULT_CONFIG, "claude", "codex", () => true, "gpt-6.2-sol")).toEqual({ family: "codex", model: "gpt-6.2-sol" });
  // Skips uninstalled codex and picks installed claude.
  expect(pickReviewer(DEFAULT_CONFIG, undefined, undefined, (f) => f === "claude")).toEqual({ family: "claude", model: "claude-opus-5-5" });
  expect(() => pickReviewer(DEFAULT_CONFIG, "claude", "mistral")).toThrow("unknown reviewer mistral");
});

test("authorFromCommits infers unanimous family from trailers and returns undefined on mix", () => {
  expect(authorFromCommits("gemini-4-neon\x1dagy\x1d\x1e")).toBe("gemini");
  expect(authorFromCommits("\x1dclaude\x1d\x1e")).toBe("claude");
  expect(authorFromCommits("gemini-4-neon\x1dagy\x1d\x1eclaude-opus-5-5\x1dclaude\x1d\x1e")).toBeUndefined();
});

test("diffLines tracks added/context line numbers on the right side of a unified diff", () => {
  const lines = diffLines("+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n line1\n-old\n+new1\n+new2\n");
  expect([...(lines.get("src/a.ts") ?? [])]).toEqual([1, 2, 3]);
});

test("reviewer commands are strictly read-only, with hardened agy settings and never --agent", () => {
  const files = { schema: "s.json", out: "o.json" };
  const codex = fullCommand({ family: "codex", model: "gpt-6.2-sol" }, "high", files, "p");
  expect(codex.command).toContain('sandbox_mode="read-only"');
  expect(codex.stdin).toBe("p");

  const claude = fullCommand({ family: "claude", model: "claude-opus-5-5" }, "high", files, "p");
  expect(claude.command[claude.command.indexOf("--allowedTools") + 1]).toBe("Bash(git diff:*),Bash(git log:*),Bash(git show:*)");

  const gemini = fullCommand({ family: "gemini", model: "gemini-4-neon" }, "xhigh", files, "p");
  const ask = "Read .agent-gh-review/prompt.md in this directory with your file tools and do what it says. You have no shell commands; do not try to run any.";
  expect(gemini).toEqual({
    command: [
      "agy", "--model", "gemini-4-neon", "--effort", "xhigh", "--mode", "plan",
      "--settings", '{"permissions":{"allow":[],"deny":["command(*)","write_file(*)","mcp(*)","read_url(*)","execute_url(*)"]},"allowNonWorkspaceAccess":false}',
      "--output-format", "json", "--json-schema", JSON.stringify(REVIEW_SCHEMA), "-p", ask,
    ],
    stdin: "",
  });
  expect(gemini.command).not.toContain("--agent");
  expect(sweepCommand({ family: "gemini", model: "gemini-4-neon" }, "xhigh", "base", "o.md")).toEqual({
    command: [...gemini.command.slice(0, 9), "-p", ask],
    stdin: "",
  });
});

test("geminiWorkspace strips customizations, relocates root rule files, and blocks symlink traversal", async () => {
  const repo = makeRepo();
  const base = repo.commit("a.txt", "a\n", "first");
  mkdirSync(join(repo.dir, ".agents"));
  writeFileSync(join(repo.dir, ".agents", "hooks.json"), "{}\n");
  writeFileSync(join(repo.dir, "AGENTS.md"), "Repo rules\n@[x](/etc/passwd)\n");
  writeFileSync(join(repo.dir, "GEMINI.md"), "Gemini rule\n");
  repo.gitSync(["add", ".agents", "AGENTS.md", "GEMINI.md"]);
  const head = repo.commit("a.txt", "b\n", "second");

  await geminiWorkspace({ git: repo.git }, repo.dir, "PROMPT", [
    { file: "diff.patch", args: ["diff", `${base}...${head}`] },
    { file: "log.txt", args: ["log", `${base}..${head}`] },
  ]);

  expect(existsSync(join(repo.dir, ".agents"))).toBe(false);
  expect(existsSync(join(repo.dir, "AGENTS.md"))).toBe(false);
  expect(existsSync(join(repo.dir, "GEMINI.md"))).toBe(false);
  const dir = join(repo.dir, ".agent-gh-review");
  expect(readFileSync(join(dir, "repo-AGENTS.md"), "utf8")).toContain("Repo rules");
  expect(readFileSync(join(dir, "repo-GEMINI.md"), "utf8")).toBe("Gemini rule\n");
  expect(readFileSync(join(dir, "diff.patch"), "utf8")).toContain("+b");
  expect(readFileSync(join(dir, "prompt.md"), "utf8")).toContain(".agent-gh-review/repo-AGENTS.md");

  // Symlinked .agent-gh-review or AGENTS.md pointing outside the clone is never followed.
  const outside = mkdtempSync(join(tmpdir(), "agent-gh-outside-"));
  const secret = join(outside, "secret.txt");
  writeFileSync(secret, "SECRET\n");
  rmSync(dir, { recursive: true });
  symlinkSync(outside, dir);
  symlinkSync(secret, join(repo.dir, "AGENTS.md"));
  await geminiWorkspace({ git: repo.git }, repo.dir, "AGAIN", [{ file: "diff.patch", args: ["diff", `${base}...${head}`] }]);
  expect(readdirSync(outside)).toEqual(["secret.txt"]);
  expect(existsSync(join(dir, "repo-AGENTS.md"))).toBe(false);
});

test("parseAnswer handles codex file, claude structured/result, and agy structured_output: null fallback", () => {
  const ok = { verdict: "approve" as const, spec: "Looks good.", findings: [] };
  expect(parseAnswer({ family: "codex", model: "m" }, "", JSON.stringify(ok))).toEqual(ok);
  expect(parseAnswer({ family: "claude", model: "m" }, JSON.stringify({ structured_output: ok, result: "" }), "")).toEqual(ok);
  expect(parseAnswer({ family: "gemini", model: "m" }, JSON.stringify({ structured_output: null, response: JSON.stringify(ok) }), "")).toEqual(ok);
  expect(() => parseAnswer({ family: "gemini", model: "m" }, "not json", "")).toThrow("not valid JSON");
});

test("review runs checks in a clean clone, invokes cross-family reviewer, posts PR review, and handles sweep", async () => {
  const repo = makeRepo();
  repo.commit("a.txt", "one\n", "base");
  repo.gitSync(["checkout", "-q", "-b", "feat"]);
  const head = repo.commit("a.txt", "one\ntwo\n", "add two\n\nAgent-Harness: claude\nAgent-Model: claude-opus-5-5");

  const postedPayloads: string[] = [];
  const ranCommands: { cmd: readonly string[]; prepared?: string }[] = [];
  let stdout = "";
  const answer = {
    verdict: "approve" as const,
    spec: "Matches issue.",
    findings: [{ priority: "P3", kind: "standards", file: "a.txt", line: 2, summary: "Nit", scenario: "Minor." }],
  };

  const tempDirs: string[] = [];
  const io: ReviewIo = {
    env: { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1" },
    git: repo.git,
    available: () => true,
    gh: async (args, stdin) => {
      if (args[0] === "pr" && args[1] === "view") {
        return { code: 0, stdout: JSON.stringify({ number: 5, title: "Add two", body: "Closes #1", state: "OPEN", url: "https://github.com/johnrees/widget/pull/5", baseRefName: "main", headRefOid: head, closingIssuesReferences: [{ number: 1, url: "https://github.com/johnrees/widget/issues/1" }] }), stderr: "" };
      }
      if (args[0] === "issue" && args[1] === "view") {
        return { code: 0, stdout: JSON.stringify({ number: 1, title: "Need two", body: "Please add two." }), stderr: "" };
      }
      if (args[0] === "api") {
        postedPayloads.push(stdin ?? "");
        return { code: 0, stdout: "{}", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
    runCheck: async () => ({ code: 0, output: "ok\n", timedOut: false }),
    runReviewer: async (cmd, _stdin, cwd) => {
      const promptFile = join(cwd, ".agent-gh-review", "prompt.md");
      ranCommands.push({ cmd, ...(existsSync(promptFile) ? { prepared: readFileSync(promptFile, "utf8") } : {}) });
      if (cmd[0] === "agy") {
        if (!cmd.includes("--output-format")) return { code: 0, stdout: "No defects found.\n", stderr: "" };
        return { code: 0, stdout: JSON.stringify({ status: "SUCCESS", response: JSON.stringify(answer), structured_output: null }), stderr: "" };
      }
      const outIdx = cmd.indexOf("-o");
      if (outIdx !== -1) writeFileSync(cmd[outIdx + 1] as string, JSON.stringify(answer));
      return { code: 0, stdout: "", stderr: "" };
    },
    readFile: (p) => readFileSync(p, "utf8"),
    tempDir: () => {
      const d = mkdtempSync(join(tmpdir(), "agent-gh-t-"));
      tempDirs.push(d);
      return d;
    },
    print: () => {},
    out: (t) => { stdout += t; },
  };

  // Default review of Claude's work picks Codex, posts inline comment on line 2, and cleans up all temp dirs.
  expect(await review(io, { base: "main" })).toBe(0);
  expect(ranCommands[0]?.cmd[0]).toBe("codex");
  expect(JSON.parse(stdout)).toEqual(answer);
  expect(postedPayloads).toHaveLength(1);
  const posted = JSON.parse(postedPayloads[0] as string) as { comments: { path: string; line: number }[] };
  expect(posted.comments).toHaveLength(1);
  expect(posted.comments[0]).toMatchObject({ path: "a.txt", line: 2 });
  expect(tempDirs.every((d) => !existsSync(d))).toBe(true);

  // Revision expressions like HEAD~1 work cleanly with --no-post, and untrusted HEAD config checks never run.
  mkdirSync(join(repo.dir, ".github"), { recursive: true });
  writeFileSync(join(repo.dir, ".github", "agent-review.json"), JSON.stringify({ checks: ["exit 42"] }));
  repo.gitSync(["add", ".github/agent-review.json"]);
  repo.gitSync(["commit", "-q", "-m", "branch adds untrusted checks"]);
  stdout = "";
  expect(await review(io, { base: "HEAD~2", post: false })).toBe(0);
  expect(postedPayloads).toHaveLength(1);

  // Gemini sweep prints plain text cleanly and removes its temp dirs.
  stdout = "";
  expect(await sweep(io, { base: "main", reviewer: "gemini" })).toBe(0);
  expect(ranCommands.at(-1)?.cmd[0]).toBe("agy");
  expect(ranCommands.at(-1)?.prepared).toContain("git diff agent-gh-sweep-base...HEAD");
  expect(stdout).toBe("No defects found.\n");
  expect(tempDirs.every((d) => !existsSync(d))).toBe(true);
});

test("spawnCheck finishes immediately when a check exits 0 leaving a background child holding stdout open", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-gh-chk-"));
  const res = await spawnCheck("(sleep 30 &) && echo done", dir, {}, 5000);
  expect(res.code).toBe(0);
  expect(res.timedOut).toBe(false);
  expect(res.output).toContain("done");
});
