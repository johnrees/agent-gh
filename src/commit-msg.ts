import { readFileSync, writeFileSync } from "node:fs";
import { detectIdentity, type Env } from "./identity.ts";

const AGENT_TRAILERS = /^(Agent-Harness|Agent-Model|Agent-Effort|Agent-Session):/i;

const commentChar = (cwd?: string): string => {
  const opts = { ...(cwd ? { cwd } : {}), stdout: "pipe" as const, stderr: "ignore" as const };
  for (const key of ["core.commentString", "core.commentChar"]) {
    const r = Bun.spawnSync(["git", "config", "--get", key], opts);
    const val = r.exitCode === 0 ? r.stdout.toString().trim() : "";
    if (val && val !== "auto") return val;
  }
  return "#";
};

/** True when the message has non-blank text (outside comments when stripping) before any `-v` scissors line. */
export const hasMessage = (text: string, prefix = "#", strip = true): boolean => {
  const lines = text.split(/\r?\n/);
  const scissors = lines.indexOf(`${prefix} ------------------------ >8 ------------------------`);
  return (scissors === -1 ? lines : lines.slice(0, scissors)).some(
    (line) => line.trim() !== "" && !(strip && line.startsWith(prefix)),
  );
};

/** Strips prior `Agent-*` lines only inside a genuine trailing trailer block preceded by a blank line. */
export const stripStaleTrailers = (text: string, prefix = "#"): string => {
  const lines = text.split("\n");
  const scissors = lines.indexOf(`${prefix} ------------------------ >8 ------------------------`);
  const head = scissors === -1 ? lines : lines.slice(0, scissors);
  const tail = scissors === -1 ? [] : lines.slice(scissors);
  let cut = head.length;
  while (cut > 0 && (head[cut - 1]?.trim() === "" || head[cut - 1]?.startsWith(prefix))) cut--;
  let start = cut;
  while (start > 0 && /^[A-Za-z0-9-]+:\s/.test(head[start - 1] ?? "")) start--;
  if (start === cut || start === 0 || head[start - 1]?.trim() !== "") return text;
  return [...head.slice(0, start), ...head.slice(start, cut).filter((l) => !AGENT_TRAILERS.test(l)), ...head.slice(cut), ...tail].join("\n");
};

/** `agent-gh commit-msg <file>`: adds `Agent-*` trailers in agent sessions; no-op for humans or empty messages. */
export const commitMsg = (file: string, env: Env, cwd?: string): number => {
  const identity = detectIdentity(env);
  if (!identity) return 0;

  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { console.error(`agent-gh: cannot read ${file}`); return 1; }

  const prefix = commentChar(cwd);
  // `git commit -m '#123'` sets GIT_EDITOR=: and does not strip `#` lines.
  const strip = env.GIT_EDITOR !== ":";
  if (!hasMessage(text, prefix, strip)) return 0;

  const cleaned = stripStaleTrailers(text, prefix);
  if (cleaned !== text) writeFileSync(file, cleaned);

  const trailers: [string, string][] = [
    ["Agent-Harness", identity.harness],
    ...(identity.model ? [["Agent-Model", identity.model] as [string, string]] : []),
    ...(identity.effort ? [["Agent-Effort", identity.effort] as [string, string]] : []),
    ...(identity.session ? [["Agent-Session", identity.session] as [string, string]] : []),
  ];
  const args = [
    "git", "interpret-trailers", "--in-place", "--no-divider", "--if-exists", "replace",
    ...trailers.flatMap(([k, v]) => ["--trailer", `${k}: ${v}`]),
    file,
  ];
  const res = Bun.spawnSync(args, { ...(cwd ? { cwd } : {}), stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  if (res.exitCode !== 0) { console.error(`agent-gh: git interpret-trailers failed: ${res.stderr.toString().trim()}`); return 1; }
  return 0;
};
