#!/usr/bin/env bun
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { commitMsg } from "./commit-msg.ts";
import { doctor, install } from "./install.ts";
import { defaultReviewIo, EFFORTS, type Effort, review } from "./review.ts";
import { defaultSetupRepoIo, setupRepo } from "./setup-repo.ts";
import { VERSION } from "./version.ts";

const USAGE = `usage:
  agent-gh review [--base REF] [--reviewer F] [--model M] [--effort E] [--no-checks] [--pr N] [--issue N] [--post]
  agent-gh sweep  [--base REF] [--reviewer F] [--model M] [--effort E]   (skip checks, never post)
  agent-gh commit-msg <file>
  agent-gh install
  agent-gh doctor
  agent-gh setup-repo [OWNER/REPO] [--bot USER] [--approvals N]
  agent-gh --version`;

const value = { type: "string" } as const;
const flag = { type: "boolean" } as const;

const num = (v: string | undefined) => {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new Error(`expected integer, got ${v}`);
  return Number(v);
};

const main = async (argv: readonly string[]): Promise<number> => {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" ||
      (["review", "sweep", "setup-repo"].includes(cmd) && rest.length === 1 && (rest[0] === "-h" || rest[0] === "--help"))) {
    console.log(USAGE);
    return 0;
  }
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
    const { values, positionals } = parseArgs({
      args: rest, allowPositionals: true, options: { repo: value, bot: value, approvals: value },
    });
    if (positionals.length > 1 || (positionals.length && values.repo !== undefined)) throw new Error(USAGE);
    const repo = values.repo ?? positionals[0];
    const bot = values.bot;
    const approvals = num(values.approvals);
    return setupRepo(defaultSetupRepoIo(process.env), {
      ...(repo !== undefined ? { repo } : {}),
      ...(bot !== undefined ? { bot } : {}),
      ...(approvals !== undefined ? { approvals } : {}),
    });
  }
  if (cmd === "review" || cmd === "sweep") {
    const isSweep = cmd === "sweep" || rest[0] === "sweep";
    const args = rest[0] === "full" || rest[0] === "sweep" ? rest.slice(1) : rest;
    const { values } = parseArgs({
      args, options: {
        pr: value, issue: value, base: value, reviewer: value, model: value, effort: value,
        post: flag, "no-post": flag, "no-checks": flag,
      },
    });
    if (values.post && (isSweep || values["no-post"])) throw new Error("--post conflicts with sweep or --no-post");
    const effort = values.effort as Effort | undefined;
    if (effort && !EFFORTS.includes(effort)) throw new Error(`--effort must be one of ${EFFORTS.join(", ")}`);
    const pr = num(values.pr);
    const issue = num(values.issue);
    return review(defaultReviewIo(process.env), {
      ...(pr !== undefined ? { pr } : {}),
      ...(issue !== undefined ? { issue } : {}),
      ...(values.base ? { base: values.base } : {}),
      ...(values.reviewer ? { reviewer: values.reviewer } : {}),
      ...(values.model ? { model: values.model } : {}),
      ...(effort ? { effort } : {}),
      post: values.post === true,
      checks: !(isSweep || values["no-checks"]),
    });
  }
  console.error(`agent-gh: unknown command ${cmd}\n${USAGE}`);
  return 1;
};

if (import.meta.main) {
  try { process.exit(await main(process.argv.slice(2))); }
  catch (e) { console.error(`agent-gh: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); }
}
