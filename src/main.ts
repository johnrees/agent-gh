#!/usr/bin/env bun
import { homedir } from "node:os";
import { commitMsg } from "./commit-msg.ts";
import { doctor, install } from "./install.ts";
import { defaultReviewIo, EFFORTS, type Effort, review } from "./review.ts";
import { defaultSetupRepoIo, setupRepo } from "./setup-repo.ts";
import { VERSION } from "./version.ts";

const USAGE = `usage:
  agent-gh review [--pr N] [--issue N] [--base REF] [--reviewer F] [--model M] [--effort E] [--no-checks] [--no-post]
  agent-gh sweep  [--base REF] [--reviewer F] [--model M] [--effort E]   (alias: review --no-checks --no-post)
  agent-gh commit-msg <file>
  agent-gh install
  agent-gh doctor
  agent-gh setup-repo [OWNER/REPO] [--bot USER] [--approvals N]
  agent-gh --version`;

const parseArgs = (args: readonly string[]) => {
  const val: Record<string, string> = {};
  const flags = new Set<string>();
  const takesValue = new Set(["--pr", "--issue", "--base", "--reviewer", "--model", "--effort"]);
  const bools = new Set(["--no-post", "--no-checks"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (bools.has(a)) { flags.add(a); continue; }
    if (takesValue.has(a) && args[i + 1] !== undefined) { val[a] = args[++i] as string; continue; }
    return undefined;
  }
  return { val, flags };
};

const num = (v: string | undefined) => {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new Error(`expected integer, got ${v}`);
  return Number(v);
};

const main = async (argv: readonly string[]): Promise<number> => {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help") { console.log(USAGE); return 0; }
  if (cmd === "-v" || cmd === "--version") { console.log(`agent-gh ${VERSION}`); return 0; }

  if (cmd === "commit-msg" || (cmd === "guard" && rest[0] === "commit-msg")) {
    const file = cmd === "commit-msg" ? rest[0] : rest[1];
    if (!file) { console.error("usage: agent-gh commit-msg <file>"); return 1; }
    return commitMsg(file, process.env);
  }
  if (cmd === "guard" && rest[0] === "pre-push") {
    console.error("agent-gh: pre-push guard retired in v2 (use GitHub rulesets); run `agent-gh install` to remove old hook");
    return 0;
  }
  if (cmd === "install") {
    if (rest.length) { console.error(USAGE); return 1; }
    return install({ home: homedir(), agentGh: process.execPath.endsWith("bun") ? "agent-gh" : process.execPath, env: process.env, print: console.error });
  }
  if (cmd === "doctor") {
    if (rest.length) { console.error(USAGE); return 1; }
    return doctor({ home: homedir(), agentGh: "agent-gh", env: process.env, print: console.log });
  }
  if (cmd === "setup-repo") {
    let repo: string | undefined;
    let bot: string | undefined;
    let approvals: number | undefined;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (a === "--repo" && rest[i + 1] !== undefined) { repo = rest[++i]; continue; }
      if (a === "--bot" && rest[i + 1] !== undefined) { bot = rest[++i]; continue; }
      if (a === "--approvals" && rest[i + 1] !== undefined) { approvals = num(rest[++i]); continue; }
      if (!a.startsWith("-") && repo === undefined) { repo = a; continue; }
      console.error(USAGE);
      return 1;
    }
    return setupRepo(defaultSetupRepoIo(process.env), {
      ...(repo !== undefined ? { repo } : {}),
      ...(bot !== undefined ? { bot } : {}),
      ...(approvals !== undefined ? { approvals } : {}),
    });
  }
  if (cmd === "review" || cmd === "sweep") {
    const isSweep = cmd === "sweep" || rest[0] === "sweep";
    const args = rest[0] === "full" || rest[0] === "sweep" ? rest.slice(1) : rest;
    const parsed = parseArgs(args);
    if (!parsed) { console.error(USAGE); return 1; }
    const effort = parsed.val["--effort"] as Effort | undefined;
    if (effort && !EFFORTS.includes(effort)) throw new Error(`--effort must be one of ${EFFORTS.join(", ")}`);
    const pr = num(parsed.val["--pr"]);
    const issue = num(parsed.val["--issue"]);
    return review(defaultReviewIo(process.env), {
      ...(pr !== undefined ? { pr } : {}),
      ...(issue !== undefined ? { issue } : {}),
      ...(parsed.val["--base"] ? { base: parsed.val["--base"] } : {}),
      ...(parsed.val["--reviewer"] ? { reviewer: parsed.val["--reviewer"] } : {}),
      ...(parsed.val["--model"] ? { model: parsed.val["--model"] } : {}),
      ...(effort ? { effort } : {}),
      ...(isSweep || parsed.flags.has("--no-post") ? { post: false } : {}),
      ...(isSweep || parsed.flags.has("--no-checks") ? { checks: false } : {}),
    });
  }
  console.error(`agent-gh: unknown command ${cmd}\n${USAGE}`);
  return 1;
};

if (import.meta.main) {
  try { process.exit(await main(process.argv.slice(2))); }
  catch (e) { console.error(`agent-gh: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); }
}
