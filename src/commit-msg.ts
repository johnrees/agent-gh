import { readFileSync, writeFileSync } from "node:fs";
import { detectIdentity, type Env } from "./identity.ts";

const AGENT_TRAILERS = /^(Agent-Harness|Agent-Model|Agent-Effort|Agent-Session):/i;
const AUTO_COMMENT_CHARS = "#;@!$%^&|:";

const gitConfig = (key: string, cwd?: string): string => {
  const res = Bun.spawnSync(["git", "config", "--get", key], { ...(cwd === undefined ? {} : { cwd }), stdout: "pipe", stderr: "ignore" });
  return res.exitCode === 0 ? res.stdout.toString().trim() : "";
};

const commentLine = (line: string | undefined, prefix: string): boolean =>
  line !== undefined && (line === prefix || line.startsWith(`${prefix} `) || line.startsWith(`${prefix}\t`));

/** Effective comment prefix (`core.commentString`, `core.commentChar`, or `auto` inferred from git's template). */
export const commentPrefix = (text: string, cwd?: string): string | undefined => {
  const raw = gitConfig("core.commentString", cwd) || gitConfig("core.commentChar", cwd);
  if (raw !== "auto") return raw || "#";
  const lines = text.split(/\r?\n/);
  const scissors = lines.find((line) => /^. -{24} >8 -{24}$/.test(line) && AUTO_COMMENT_CHARS.includes(line[0] as string));
  if (scissors !== undefined) return scissors[0] as string;
  const [last, prev] = lines.filter((line) => line.trim() !== "").reverse();
  const ch = last?.[0];
  return ch !== undefined && AUTO_COMMENT_CHARS.includes(ch) && commentLine(last, ch) && commentLine(prev, ch) ? ch : undefined;
};

/** Whether git strips comment lines for this commit (mirrors git's `commit.cleanup` default with `GIT_EDITOR=:`). */
const stripsComments = (text: string, env: Env, prefix: string | undefined, cwd?: string): boolean => {
  const cleanup = gitConfig("commit.cleanup", cwd) || "default";
  if (cleanup !== "default") return cleanup === "strip";
  return env.GIT_EDITOR !== ":" || (prefix !== undefined && text.split(/\r?\n/).some((line) => commentLine(line, prefix)));
};

/** True when the commit message has non-blank text (outside comments when git strips comments) before any `-v` scissors line. */
export const hasMessage = (text: string, prefix: string | undefined = "#", strip = true): boolean => {
  const lines = text.split(/\r?\n/);
  const scissors = prefix === undefined ? -1 : lines.indexOf(`${prefix} ------------------------ >8 ------------------------`);
  const body = scissors === -1 ? lines : lines.slice(0, scissors);
  return body.some((line) => line.trim() !== "" && !(strip && prefix !== undefined && line.startsWith(prefix)));
};

/** Removes prior `Agent-*` trailer lines ONLY inside a genuine trailing trailer block preceded by a blank line. */
export const stripStaleTrailers = (text: string, prefix: string | undefined): string => {
  const lines = text.split("\n");
  const scissors = prefix === undefined ? -1 : lines.indexOf(`${prefix} ------------------------ >8 ------------------------`);
  const head = scissors === -1 ? lines : lines.slice(0, scissors);
  const tail = scissors === -1 ? [] : lines.slice(scissors);
  let cut = head.length;
  while (cut > 0 && (head[cut - 1]?.trim() === "" || (prefix !== undefined && head[cut - 1]?.startsWith(prefix)))) cut--;
  let start = cut;
  while (start > 0 && /^[A-Za-z0-9-]+:\s/.test(head[start - 1] ?? "")) start--;
  // Require a blank-line separator before the trailer block so a subject line like `Agent-Model: fix ...` is never stripped.
  if (start === cut || start === 0 || head[start - 1]?.trim() !== "") return text;
  const kept = head.slice(start, cut).filter((line) => !AGENT_TRAILERS.test(line));
  return [...head.slice(0, start), ...kept, ...head.slice(cut), ...tail].join("\n");
};

/**
 * `agent-gh commit-msg <file>`: in an agent session, adds `Agent-Harness`
 * (plus `Agent-Model`, `Agent-Effort`, `Agent-Session` when known) via
 * `git interpret-trailers --no-divider`. No-op in a person's shell or on an empty message.
 */
export const commitMsg = (file: string, env: Env, cwd?: string): number => {
  const identity = detectIdentity(env);
  if (identity === undefined) return 0;

  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    console.error(`agent-gh: cannot read commit message ${file}`);
    return 1;
  }

  const prefix = commentPrefix(text, cwd);
  const strip = stripsComments(text, env, prefix, cwd);
  if (!hasMessage(text, prefix, strip)) return 0;

  const cleaned = stripStaleTrailers(text, prefix);
  if (cleaned !== text) writeFileSync(file, cleaned);

  const trailers: [string, string][] = [["Agent-Harness", identity.harness]];
  if (identity.model !== undefined) trailers.push(["Agent-Model", identity.model]);
  if (identity.effort !== undefined) trailers.push(["Agent-Effort", identity.effort]);
  if (identity.session !== undefined) trailers.push(["Agent-Session", identity.session]);

  const args = [
    "git", "interpret-trailers", "--in-place", "--no-divider", "--if-exists", "replace",
    ...trailers.flatMap(([key, value]) => ["--trailer", `${key}: ${value}`]),
    file,
  ];
  const result = Bun.spawnSync(args, { ...(cwd === undefined ? {} : { cwd }), stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  if (result.exitCode !== 0) {
    console.error(`agent-gh: git interpret-trailers failed: ${result.stderr.toString().trim()}`);
    return 1;
  }
  return 0;
};
