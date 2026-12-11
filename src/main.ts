#!/usr/bin/env bun
import { homedir } from "node:os";
import { commitMsg } from "./commit-msg.ts";
import { doctor, install } from "./install.ts";
import { defaultReviewIo, EFFORTS, type Effort, review, sweep } from "./review.ts";
import { VERSION } from "./version.ts";

const USAGE = `usage:
  agent-gh review [--pr N] [--issue N] [--base REF] [--reviewer F] [--model M] [--effort E] [--no-post]
      Run local checks and a read-only cross-model review in clean clones; posts to PR if open.
  agent-gh sweep [--base REF] [--reviewer F] [--model M] [--effort E]
      Quick read-only bug sweep since base; prints plain text, posts nothing.
  agent-gh commit-msg <file>
      Git commit-msg hook: adds Agent-* trailers in agent sessions (no-op for people).
  agent-gh install
      Configure global git commit-msg hook and harness instructions.
  agent-gh doctor
      Check git hook, git author, gh auth, installed reviewers, and instructions.
  agent-gh --version`;

const parseFlags = (args: readonly string[], valueFlags: readonly string[], boolFlags: readonly string[] = []) => {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (boolFlags.includes(arg)) {
      flags.add(arg);
      continue;
    }
    if (valueFlags.includes(arg)) {
      const next = args[++i];
      if (next === undefined) return undefined;
      values[arg] = next;
      continue;
    }
    return undefined;
  }
  return { values, flags };
};

const parseIntFlag = (val: string | undefined): number | undefined => {
  if (val === undefined) return undefined;
  if (!/^\d+$/.test(val)) throw new Error(`expected a positive integer, got ${val}`);
  return Number(val);
};

const parseEffort = (val: string | undefined): Effort | undefined => {
  if (val === undefined) return undefined;
  if (!EFFORTS.includes(val as Effort)) throw new Error(`--effort must be one of ${EFFORTS.join(", ")}`);
  return val as Effort;
};

const main = async (argv: readonly string[]): Promise<number> => {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(USAGE);
    return 0;
  }
  if (cmd === "-v" || cmd === "--version") {
    console.log(`agent-gh ${VERSION}`);
    return 0;
  }
  // Support both `agent-gh commit-msg <file>` and legacy `.githooks/commit-msg` (`agent-gh guard commit-msg <file>`).
  if (cmd === "commit-msg" || (cmd === "guard" && rest[0] === "commit-msg")) {
    const file = cmd === "commit-msg" ? rest[0] : rest[1];
    if (!file) {
      console.error("usage: agent-gh commit-msg <file>");
      return 1;
    }
    return commitMsg(file, process.env);
  }
  // Do not block pushes on machines that still have v1's global pre-push hook before running `agent-gh install`.
  if (cmd === "guard" && rest[0] === "pre-push") {
    console.error("agent-gh: pre-push guard was retired in v2 (use GitHub rulesets); run `agent-gh install` to remove the old hook");
    return 0;
  }
  if (cmd === "install") {
    if (rest.length > 0) { console.error(USAGE); return 1; }
    return install({ home: homedir(), agentGh: process.execPath.endsWith("bun") ? "agent-gh" : process.execPath, env: process.env, print: console.error });
  }
  if (cmd === "doctor") {
    if (rest.length > 0) { console.error(USAGE); return 1; }
    return doctor({ home: homedir(), agentGh: "agent-gh", env: process.env, print: console.log });
  }
  if (cmd === "review") {
    // Allow legacy `agent-gh review full ...` and `agent-gh review sweep ...` spellings too.
    const args = rest[0] === "full" ? rest.slice(1) : rest;
    if (rest[0] === "sweep") return main(["sweep", ...rest.slice(1)]);
    const parsed = parseFlags(args, ["--pr", "--issue", "--base", "--reviewer", "--model", "--effort"], ["--no-post"]);
    if (!parsed) { console.error(USAGE); return 1; }
    const pr = parseIntFlag(parsed.values["--pr"]);
    const issue = parseIntFlag(parsed.values["--issue"]);
    const effort = parseEffort(parsed.values["--effort"]);
    return review(defaultReviewIo(process.env), {
      ...(pr !== undefined ? { pr } : {}),
      ...(issue !== undefined ? { issue } : {}),
      ...(parsed.values["--base"] ? { base: parsed.values["--base"] } : {}),
      ...(parsed.values["--reviewer"] ? { reviewer: parsed.values["--reviewer"] } : {}),
      ...(parsed.values["--model"] ? { model: parsed.values["--model"] } : {}),
      ...(effort ? { effort } : {}),
      ...(parsed.flags.has("--no-post") ? { post: false } : {}),
    });
  }
  if (cmd === "sweep") {
    const parsed = parseFlags(rest, ["--base", "--reviewer", "--model", "--effort"]);
    if (!parsed) { console.error(USAGE); return 1; }
    const effort = parseEffort(parsed.values["--effort"]);
    return sweep(defaultReviewIo(process.env), {
      ...(parsed.values["--base"] ? { base: parsed.values["--base"] } : {}),
      ...(parsed.values["--reviewer"] ? { reviewer: parsed.values["--reviewer"] } : {}),
      ...(parsed.values["--model"] ? { model: parsed.values["--model"] } : {}),
      ...(effort ? { effort } : {}),
    });
  }
  console.error(`agent-gh: unknown command ${cmd}\n${USAGE}`);
  return 1;
};

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(`agent-gh: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
