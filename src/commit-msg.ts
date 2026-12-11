import { readFileSync, writeFileSync } from "node:fs";
import { detectIdentity, type Env } from "./identity.ts";

const AGENT_TRAILERS = /^(Agent-Harness|Agent-Model|Agent-Effort|Agent-Session):/i;

const readCommentPrefix = (cwd?: string): string => {
  const opts = { ...(cwd === undefined ? {} : { cwd }), stdout: "pipe" as const, stderr: "ignore" as const };
  const res = Bun.spawnSync(["git", "config", "--get", "core.commentString"], opts);
  const str = res.exitCode === 0 ? res.stdout.toString().trim() : "";
  if (str !== "" && str !== "auto") return str;
  const ch = Bun.spawnSync(["git", "config", "--get", "core.commentChar"], opts);
  const char = ch.exitCode === 0 ? ch.stdout.toString().trim() : "";
  return char !== "" && char !== "auto" ? char : "#";
};

/** True when the commit message has non-blank, non-comment text before any `-v` scissors line. */
export const hasMessage = (text: string, prefix = "#"): boolean => {
  const lines = text.split(/\r?\n/);
  const scissors = lines.indexOf(`${prefix} ------------------------ >8 ------------------------`);
  const body = scissors === -1 ? lines : lines.slice(0, scissors);
  return body.some((line) => line.trim() !== "" && !line.startsWith(prefix));
};

/** Removes prior `Agent-*` trailer lines in the trailing block (so `--amend` drops stale effort/model). */
const stripStaleTrailers = (text: string, prefix: string): string => {
  const lines = text.split("\n");
  const scissors = lines.indexOf(`${prefix} ------------------------ >8 ------------------------`);
  const head = scissors === -1 ? lines : lines.slice(0, scissors);
  const tail = scissors === -1 ? [] : lines.slice(scissors);
  let cut = head.length;
  while (cut > 0 && (head[cut - 1]?.trim() === "" || head[cut - 1]?.startsWith(prefix))) cut--;
  let start = cut;
  while (start > 0 && /^[A-Za-z0-9-]+:\s/.test(head[start - 1] ?? "")) start--;
  const kept = head.slice(start, cut).filter((line) => !AGENT_TRAILERS.test(line));
  return [...head.slice(0, start), ...kept, ...head.slice(cut), ...tail].join("\n");
};

/**
 * `agent-gh commit-msg <file>`: in an agent session, adds `Agent-Harness`
 * (plus `Agent-Model`, `Agent-Effort`, `Agent-Session` when known) via
 * `git interpret-trailers`. No-op in a person's shell or on an empty message.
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

  const prefix = readCommentPrefix(cwd);
  if (!hasMessage(text, prefix)) return 0;

  const cleaned = stripStaleTrailers(text, prefix);
  if (cleaned !== text) writeFileSync(file, cleaned);

  const trailers: [string, string][] = [["Agent-Harness", identity.harness]];
  if (identity.model !== undefined) trailers.push(["Agent-Model", identity.model]);
  if (identity.effort !== undefined) trailers.push(["Agent-Effort", identity.effort]);
  if (identity.session !== undefined) trailers.push(["Agent-Session", identity.session]);

  const args = [
    "git", "interpret-trailers", "--in-place", "--if-exists", "replace",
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
