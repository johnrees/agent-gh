import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childEnv } from "../src/env.ts";
import { Failure } from "../src/failure.ts";
import { familyOfHost, familyOfModel, familyOfProvider } from "../src/family.ts";
import {
  codexProviderOf,
  detectHarness,
  detectIdentity,
  type Env,
  inAgentSession,
  personShell,
  piAnswer,
  type PiTranscript,
} from "../src/harness.ts";
import { parseRepo, repoFlag, resolveRepo } from "../src/repo.ts";

const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof Failure) return `${error.stage}: ${error.detail}`;
    throw error;
  }
  throw new Error("expected a Failure");
};

const CLAUDE: Env = { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1" };
const AGY: Env = { ANTIGRAVITY_AGENT: "1", ANTIGRAVITY_CONVERSATION_ID: "646cbdc7-b361-488c-9b05-cb70162e90c9" };
const noCodexConfig = () => undefined;
const identity = (
  env: Env,
  codexProvider: (env: Env) => string | undefined = noCodexConfig,
  piTranscript: PiTranscript = () => undefined,
) => detectIdentity(env, codexProvider, piTranscript);

test("each harness is detected by the variable it sets", () => {
  expect(detectHarness(CLAUDE)).toBe("claude");
  expect(detectHarness({ CODEX_THREAD_ID: "t" })).toBe("codex");
  expect(detectHarness({ CODEX_SESSION_ID: "s" })).toBe("codex");
  expect(detectHarness({ PI_SESSION_ID: "p" })).toBe("pi");
  expect(detectHarness({ OPENCODE_TERMINAL: "1" })).toBe("opencode");
  expect(detectHarness(AGY)).toBe("agy");
});

test("ANTIGRAVITY_AGENT without a conversation, or a conversation without it, is a person's terminal, not an agy session", () => {
  expect(inAgentSession({ ANTIGRAVITY_AGENT: "1" })).toBe(false);
  expect(personShell({ ANTIGRAVITY_AGENT: "1" })).toBe(true);
  expect(personShell({ ANTIGRAVITY_CONVERSATION_ID: "c" })).toBe(true);
  expect(inAgentSession(AGY)).toBe(true);
  expect(detectHarness({ AGENT_GH_HARNESS: "agy" })).toBe("agy");
});

test("an IDE terminal's CLAUDECODE alone is a person, not an agent", () => {
  expect(inAgentSession({ CLAUDECODE: "1" })).toBe(false);
  expect(refusal(() => detectHarness({ CLAUDECODE: "1" }))).toContain("no agent harness detected");
  expect(inAgentSession(CLAUDE)).toBe(true);
});

test("a runner that names its harness is an agent session, so its commits are credited", () => {
  expect(inAgentSession({ AGENT_GH_HARNESS: "codex" })).toBe(true);
  expect(inAgentSession({ AGENT_GH_HARNESS: "nope" })).toBe(false);
  expect(inAgentSession({ AGENT_GH_HARNESS: "" })).toBe(false);
});

test("a person's shell is where no harness is found, not where detection fails", () => {
  // pi's `!` commands carry none of its session variables; an IDE terminal sets CLAUDECODE alone.
  expect(personShell({})).toBe(true);
  expect(personShell({ CLAUDECODE: "1", AGENT_GH_HARNESS: "" })).toBe(true);
  expect(personShell({ PI_SESSION_ID: "p" })).toBe(false);
  expect(personShell({ ...CLAUDE, CODEX_THREAD_ID: "t" })).toBe(false);
  expect(personShell({ AGENT_GH_HARNESS: "codex" })).toBe(false);
  expect(personShell({ AGENT_GH_HARNESS: "nope" })).toBe(false);
});

test("no harness, or two, is refused", () => {
  expect(refusal(() => detectHarness({}))).toBe(
    "detecting the harness: no agent harness detected; run gh yourself, agent-gh is for agent sessions",
  );
  expect(refusal(() => detectHarness({ ...CLAUDE, CODEX_THREAD_ID: "t" }))).toContain("matches claude and codex");
  expect(refusal(() => detectHarness({ ...CLAUDE, OPENCODE_TERMINAL: "1" }))).toContain("matches claude and opencode");
});

test("AGENT_GH_HARNESS names a harness only when none is detected", () => {
  expect(detectHarness({ AGENT_GH_HARNESS: "claude" })).toBe("claude");
  expect(detectHarness({ ...CLAUDE, AGENT_GH_HARNESS: "claude" })).toBe("claude");
  expect(refusal(() => detectHarness({ ...CLAUDE, AGENT_GH_HARNESS: "codex" }))).toBe(
    "detecting the harness: AGENT_GH_HARNESS=codex cannot override the detected harness claude",
  );
  expect(refusal(() => detectHarness({ AGENT_GH_HARNESS: "copilot" }))).toContain("unknown harness");
});

test("model ids, vendors, providers, and hosts map to one family", () => {
  expect(familyOfModel("claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("anthropic/claude-sonnet-5")).toBe("claude");
  expect(familyOfModel("gpt-6")).toBe("codex");
  expect(familyOfModel("o3-mini")).toBe("codex");
  expect(familyOfModel("gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google/gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google-vertex/gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("opencode/gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("deepseek-chat")).toBe("deepseek");
  expect(familyOfModel("openrouter/deepseek/deepseek-r2")).toBe("deepseek");
  expect(familyOfModel("kimi-k2")).toBe("kimi");
  expect(familyOfModel("qwen3-coder")).toBe("qwen");
  expect(familyOfModel("anthropic/gpt-6")).toBeUndefined();
  expect(familyOfModel("mistral-large")).toBeUndefined();
  expect(familyOfModel("opus")).toBeUndefined();
  expect(familyOfProvider("google-gemini-cli")).toBe("gemini");
  expect(familyOfProvider("openrouter")).toBeUndefined();
  expect(familyOfHost("generativelanguage.googleapis.com")).toBe("gemini");
  expect(familyOfHost("api.deepseek.com")).toBe("deepseek");
  expect(familyOfHost("gateway.example.com")).toBeUndefined();
  // GLM's App is now Gemini's: GLM models have no family.
  expect(familyOfModel("glm-4.6")).toBeUndefined();
  expect(familyOfModel("z-ai/glm-4.6")).toBeUndefined();
  expect(familyOfProvider("zai")).toBeUndefined();
  expect(familyOfHost("api.z.ai")).toBeUndefined();
  // Antigravity and Vertex AI serve Claude and others too: the model id decides.
  expect(familyOfProvider("google-antigravity")).toBeUndefined();
  expect(familyOfProvider("google-vertex")).toBeUndefined();
  expect(familyOfModel("google-antigravity/claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("google-vertex/claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("google-vertex/llama-9")).toBeUndefined();
});

test("Claude Code is claude on Anthropic's API, with its effort when set", () => {
  expect(identity(CLAUDE)).toEqual({ harness: "claude", family: "claude" });
  expect(identity({ ...CLAUDE, CLAUDE_EFFORT: "xhigh", ANTHROPIC_MODEL: "claude-opus-5-5" })).toEqual({
    harness: "claude",
    family: "claude",
    model: "claude-opus-5-5",
    effort: "xhigh",
  });
  // An alias resolves per backend, so it is no model id.
  expect(identity({ ...CLAUDE, ANTHROPIC_MODEL: "opus" })).toEqual({ harness: "claude", family: "claude" });
});

test("Claude Code with another backend publishes as that family", () => {
  expect(identity({ ...CLAUDE, ANTHROPIC_BASE_URL: "https://api.moonshot.ai/anthropic", ANTHROPIC_MODEL: "kimi-k2" })).toEqual({
    harness: "claude",
    family: "kimi",
    model: "kimi-k2",
  });
  expect(identity({ ...CLAUDE, ANTHROPIC_BASE_URL: "https://api.kimi.com/coding" }).family).toBe("kimi");
  expect(identity({ ...CLAUDE, ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic" }).family).toBe("deepseek");
  expect(
    identity({ ...CLAUDE, ANTHROPIC_BASE_URL: "https://gateway.example.com", ANTHROPIC_DEFAULT_SONNET_MODEL: "kimi-k2" }).family,
  ).toBe("kimi");
});

test("Claude Code refuses a gateway it cannot place, disagreeing settings, and a bad URL", () => {
  const gateway = refusal(() => identity({ ...CLAUDE, ANTHROPIC_BASE_URL: "https://gateway.example.com/v1?key=SECRET-7c2" }));
  expect(gateway).toContain("Claude Code talks to gateway.example.com, which serves no single model family");
  expect(gateway).not.toContain("SECRET-7c2");
  expect(refusal(() => identity({ ...CLAUDE, ANTHROPIC_BASE_URL: "https://api.moonshot.ai/anthropic", ANTHROPIC_MODEL: "deepseek-chat" }))).toContain(
    "the signals disagree (ANTHROPIC_BASE_URL: kimi, ANTHROPIC_MODEL: deepseek)",
  );
  expect(refusal(() => identity({ ...CLAUDE, ANTHROPIC_MODEL: "kimi-k2" }))).toContain("ANTHROPIC_BASE_URL: claude, ANTHROPIC_MODEL: kimi");
  expect(refusal(() => identity({ ...CLAUDE, ANTHROPIC_BASE_URL: "not a url SECRET-9d1" }))).toBe(
    "detecting the model: ANTHROPIC_BASE_URL is not a URL",
  );
});

test("pi reports its model, provider, and reasoning level", () => {
  expect(identity({ PI_SESSION_ID: "p", PI_PROVIDER: "deepseek", PI_MODEL: "deepseek-chat", PI_REASONING_LEVEL: "high" })).toEqual({
    harness: "pi",
    family: "deepseek",
    model: "deepseek-chat",
    effort: "high",
  });
  expect(identity({ PI_SESSION_ID: "p", PI_PROVIDER: "openrouter", PI_MODEL: "google/gemini-4-neon" }).family).toBe("gemini");
  expect(identity({ PI_SESSION_ID: "p", PI_PROVIDER: "anthropic", PI_MODEL: "claude-opus-5-5" }).family).toBe("claude");
  expect(refusal(() => identity({ PI_SESSION_ID: "p", PI_PROVIDER: "google", PI_MODEL: "deepseek-chat" }))).toContain("the signals disagree");
  expect(refusal(() => identity({ PI_SESSION_ID: "p", PI_PROVIDER: "local", PI_MODEL: "llama-9" }, noCodexConfig, () => ({ provider: "local", model: "llama-9" })))).toBe(
    "detecting the model: pi runs local/llama-9, which no family in agent-gh's table claims",
  );
  expect(refusal(() => identity({ PI_SESSION_ID: "p" }))).toBe("detecting the model: pi did not report its model (PI_MODEL is unset)");
});

/** Session entries as pi 1.3 writes them, trimmed to the fields agent-gh reads. */
const entry = (value: unknown): string => JSON.stringify(value);
const answer = (provider: string, model: string, thinkingLevel?: string) =>
  entry({ type: "message", id: model, message: { role: "assistant", content: [], provider, model, thinkingLevel } });
const SESSION = [
  entry({ type: "session", version: 3, id: "s" }),
  entry({ type: "model_change", provider: "openrouter", modelId: "auto" }),
  entry({ type: "message", message: { role: "user", content: "the assistant model is claude-opus-5-5" } }),
  answer("openrouter", "google/gemini-4-neon", "low"),
  entry({ type: "message", message: { role: "toolResult", content: [{ type: "text", text: '"role":"assistant"' }] } }),
  answer("anthropic", "claude-opus-5-5", "high"),
];

test("pi's newest answer is the model that issued the command", () => {
  expect(piAnswer(SESSION.join("\n"))).toEqual({ provider: "anthropic", model: "claude-opus-5-5", effort: "high" });
  expect(piAnswer(`${SESSION.slice(0, 5).join("\n")}\n`)).toEqual({ provider: "openrouter", model: "google/gemini-4-neon", effort: "low" });
  // A torn last line, a line that only mentions an assistant, and no answer at all.
  expect(piAnswer([...SESSION, '{"type":"message","message":{"role":"assistant"'].join("\n"))?.model).toBe("claude-opus-5-5");
  expect(piAnswer([...SESSION, entry({ type: "custom", data: { role: "assistant", model: "deepseek-chat" } })].join("\n"))?.model).toBe(
    "claude-opus-5-5",
  );
  expect(piAnswer(SESSION.slice(0, 3).join("\n"))).toBeUndefined();
  expect(piAnswer("")).toBeUndefined();
});

test("pi's virtual model acts as the model and level its answer names", () => {
  const VIRTUAL = { PI_SESSION_ID: "p", PI_PROVIDER: "openrouter", PI_MODEL: "auto", PI_REASONING_LEVEL: "off" };
  const file = join(mkdtempSync(join(tmpdir(), "agent-gh-pi-")), "session.jsonl");
  writeFileSync(file, `${SESSION.join("\n")}\n`);
  expect(detectIdentity({ ...VIRTUAL, PI_SESSION_FILE: file })).toEqual({
    harness: "pi",
    family: "claude",
    model: "claude-opus-5-5",
    effort: "high",
  });

  // Listed under a family's provider, a virtual model still routes anywhere.
  const routed = { provider: "anthropic", model: "claude-opus-5-5" };
  expect(identity({ ...VIRTUAL, PI_PROVIDER: "openai-codex" }, noCodexConfig, () => routed)).toEqual({
    harness: "pi",
    family: "claude",
    model: "claude-opus-5-5",
  });
  // An ephemeral session keeps no answer, and the provider of a selection that names no family is no evidence.
  const unresolved = "which no family in agent-gh's table claims, and no session file (PI_SESSION_FILE) names the model that answered";
  expect(refusal(() => identity({ ...VIRTUAL, PI_PROVIDER: "openai-codex" }))).toBe(
    `detecting the model: pi runs openai-codex/auto, ${unresolved}; run a model id the table claims, or a saved session`,
  );
  expect(refusal(() => identity({ ...VIRTUAL, PI_PROVIDER: "google", PI_MODEL: "z1-preview" }))).toContain(`pi runs google/z1-preview, ${unresolved}`);
  expect(identity({ ...VIRTUAL, PI_PROVIDER: "google", PI_MODEL: "z1-preview" }, noCodexConfig, () => ({ provider: "google", model: "z1-preview" })).family).toBe(
    "gemini",
  );
  expect(refusal(() => identity(VIRTUAL, noCodexConfig, () => ({ provider: "local", model: "llama-9" })))).toBe(
    "detecting the model: pi runs openrouter/auto, answering with local/llama-9, which no family in agent-gh's table claims",
  );
  expect(refusal(() => identity(VIRTUAL, noCodexConfig, () => ({ provider: "google", model: "deepseek-chat" })))).toBe(
    "detecting the model: the signals disagree (PI_SESSION_FILE model: deepseek, PI_SESSION_FILE provider: gemini); fix the session's model settings",
  );
  expect(refusal(() => identity({ ...VIRTUAL, AGENT_GH_MODEL: "gemini-4-neon" }, noCodexConfig, () => routed))).toBe(
    "detecting the model: AGENT_GH_MODEL=gemini-4-neon (gemini) disagrees with the pi session's claude model",
  );
});

test("a pi model the environment places needs no transcript", () => {
  const unread = () => {
    throw new Error("the transcript must not be read");
  };
  expect(identity({ PI_SESSION_ID: "p", PI_PROVIDER: "openrouter", PI_MODEL: "google/gemini-4-neon" }, noCodexConfig, unread).family).toBe("gemini");
  expect(refusal(() => identity({ PI_SESSION_ID: "p", PI_PROVIDER: "google" }, noCodexConfig, unread))).toBe(
    "detecting the model: pi did not report its model (PI_MODEL is unset)",
  );
});

test("AGENT_GH_MODEL never overrides a model the harness reports", () => {
  expect(refusal(() => identity({ PI_SESSION_ID: "p", PI_MODEL: "gemini-4-neon", AGENT_GH_MODEL: "deepseek-chat" }))).toBe(
    "detecting the model: AGENT_GH_MODEL=deepseek-chat (deepseek) disagrees with the pi session's gemini model",
  );
  expect(refusal(() => identity({ ...CLAUDE, AGENT_GH_MODEL: "gemini-4-neon" }))).toContain("disagrees with the claude session's claude model");
  expect(identity({ ...CLAUDE, AGENT_GH_MODEL: "claude-opus-5-5" })).toEqual({ harness: "claude", family: "claude", model: "claude-opus-5-5" });
});

test("Codex is the codex family on OpenAI unless its config or the session says otherwise", () => {
  expect(identity({ CODEX_THREAD_ID: "t" })).toEqual({ harness: "codex", family: "codex" });
  expect(identity({ CODEX_THREAD_ID: "t" }, () => "openai")).toEqual({ harness: "codex", family: "codex" });
  expect(refusal(() => identity({ CODEX_THREAD_ID: "t" }, () => "google"))).toContain(
    "Codex's config uses model_provider google, and Codex does not tell shell commands which model runs; declare it with shell_environment_policy.set.AGENT_GH_MODEL",
  );
  expect(identity({ CODEX_THREAD_ID: "t", AGENT_GH_MODEL: "gemini-4-neon" }, () => "google")).toEqual({
    harness: "codex",
    family: "gemini",
    model: "gemini-4-neon",
  });
});

test("opencode needs the model declared at launch", () => {
  expect(refusal(() => identity({ OPENCODE_TERMINAL: "1" }))).toContain("opencode does not tell shell commands which model runs");
  expect(identity({ OPENCODE_TERMINAL: "1", AGENT_GH_MODEL: "google-vertex/gemini-4-neon" })).toEqual({
    harness: "opencode",
    family: "gemini",
    model: "google-vertex/gemini-4-neon",
  });
  expect(identity({ OPENCODE_TERMINAL: "1", AGENT_GH_MODEL: "deepseek-chat", AGENT_GH_PROVIDER: "deepseek" }).family).toBe("deepseek");
  expect(refusal(() => identity({ OPENCODE_TERMINAL: "1", AGENT_GH_MODEL: "deepseek-chat", AGENT_GH_PROVIDER: "google" }))).toContain(
    "the signals disagree (AGENT_GH_MODEL: deepseek, AGENT_GH_PROVIDER: gemini)",
  );
  expect(refusal(() => identity({ OPENCODE_TERMINAL: "1", AGENT_GH_MODEL: "llama-9" }))).toBe(
    "detecting the model: AGENT_GH_MODEL=llama-9 belongs to no family in agent-gh's table",
  );
});

test("agy needs the model declared at launch, and may run Claude as well as Gemini", () => {
  expect(refusal(() => identity(AGY))).toContain("agy does not tell shell commands which model runs");
  expect(identity({ ...AGY, AGENT_GH_MODEL: "gemini-4-neon" })).toEqual({ harness: "agy", family: "gemini", model: "gemini-4-neon" });
  expect(identity({ ...AGY, AGENT_GH_MODEL: "claude-opus-5-5-high" }).family).toBe("claude");
  // Claude Code running agy hands it Claude's variables: one harness inside another is refused.
  expect(refusal(() => detectHarness({ ...CLAUDE, ...AGY }))).toContain("matches claude and agy");
});

test("a runner names its harness and declares its model", () => {
  expect(identity({ AGENT_GH_HARNESS: "codex" })).toEqual({ harness: "codex", family: "codex" });
  expect(identity({ AGENT_GH_HARNESS: "opencode", AGENT_GH_MODEL: "deepseek-chat" }).family).toBe("deepseek");
});

test("Codex's default provider is read from the keys that select it", () => {
  expect(codexProviderOf('model = "gpt-6"\n')).toBeUndefined();
  expect(codexProviderOf('model_provider = "zai" # glm\nmodel = "glm-4.6"\n')).toBe("zai");
  expect(codexProviderOf("model_provider = 'openai'\n")).toBe("openai");
  expect(
    codexProviderOf('profile = "glm"\n\n[profiles.glm]\nmodel_provider = "zai"\n\n[model_providers.zai]\nname = "Z.ai"\n'),
  ).toBe("zai");
  expect(codexProviderOf('[profiles.glm]\nmodel_provider = "zai"\n')).toBeUndefined();
  expect(codexProviderOf('[model_providers.zai]\nmodel_provider = "not top level"\n')).toBeUndefined();
});

test("the child environment appends to inherited git config, replaces John's token with the App's, and keeps John's author", () => {
  const parent: Env = {
    HOME: "/home/x",
    GH_DEBUG: "api",
    GH_TOKEN: "ghp_johns_own",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.editor",
    GIT_CONFIG_VALUE_0: "vi",
    GIT_CONFIG_KEY_1: "user.name",
    GIT_CONFIG_VALUE_1: "Someone",
  };
  const env = childEnv(parent, "ghu_x", { owner: "johnrees", name: "penmon" });
  expect(env.HOME).toBe("/home/x");
  expect(env.GH_DEBUG).toBeUndefined();
  expect(env.GH_TOKEN).toBe("ghu_x");
  expect(env.GIT_CONFIG_KEY_0).toBe("core.editor");
  expect(env.GIT_CONFIG_KEY_1).toBe("user.name");
  expect(env.GITHUB_TOKEN).toBe("ghu_x");
  expect(env.GIT_CONFIG_COUNT).toBe("6");
  expect([2, 3, 4, 5].map((n) => [env[`GIT_CONFIG_KEY_${n}`], env[`GIT_CONFIG_VALUE_${n}`]])).toEqual([
    ["credential.helper", ""],
    ["credential.https://github.com.helper", "!gh auth git-credential"],
    ["url.https://github.com/.insteadOf", "git@github.com:"],
    ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
  ]);
  expect(env.GIT_SSH_COMMAND).toContain("exit 1");
  expect(env.GIT_TERMINAL_PROMPT).toBe("0");
  expect(env.GH_PROMPT_DISABLED).toBe("1");
  expect(env.GH_HOST).toBe("github.com");
  expect(env.GIT_AUTHOR_NAME).toBeUndefined();
});

test("the child environment keeps mise quiet, so its banner never reaches git's credential helper", () => {
  expect(childEnv({ MISE_QUIET: "0" }, "ghu_x", { owner: "johnrees", name: "penmon" }).MISE_QUIET).toBe("1");
});

test("repositories parse from every form gh and git use", () => {
  const penmon = { owner: "johnrees", name: "penmon" };
  for (const value of [
    "johnrees/penmon",
    "github.com/johnrees/penmon",
    "https://github.com/johnrees/penmon",
    "https://github.com/johnrees/penmon.git",
    "git@github.com:johnrees/penmon.git",
    "ssh://git@github.com/johnrees/penmon.git",
  ]) {
    expect(parseRepo(value)).toEqual(penmon);
  }
  for (const value of ["gitlab.com/johnrees/penmon", "https://gitlab.com/a/b", "penmon", "a/b/c/d", "a b/c"]) {
    expect(parseRepo(value)).toBeUndefined();
  }
});
test("gh's repo flag is found in every spelling", () => {
  expect(repoFlag(["pr", "view", "-R", "a/b"])).toBe("a/b");
  expect(repoFlag(["pr", "view", "-Ra/b"])).toBe("a/b");
  expect(repoFlag(["pr", "view", "-R=a/b"])).toBe("a/b");
  expect(repoFlag(["pr", "view", "--repo", "a/b"])).toBe("a/b");
  expect(repoFlag(["pr", "view", "--repo=a/b"])).toBe("a/b");
  expect(repoFlag(["pr", "create", "--", "-R", "a/b"])).toBeUndefined();
});
test("the repository comes from the flag, then GH_REPO, then a github.com origin, else none", async () => {
  const origin = async () => "git@github.com:johnrees/soltui.git";
  expect(await resolveRepo("gh", ["pr", "view", "-R", "a/flag"], { GH_REPO: "a/env" }, origin)).toEqual({ owner: "a", name: "flag" });
  expect(await resolveRepo("gh", ["pr", "view"], { GH_REPO: "a/env" }, origin)).toEqual({ owner: "a", name: "env" });
  expect(await resolveRepo("gh", ["pr", "view"], {}, origin)).toEqual({ owner: "johnrees", name: "soltui" });
  expect(await resolveRepo("git", ["push", "-R", "a/flag"], {}, origin)).toEqual({ owner: "johnrees", name: "soltui" });
  expect(await resolveRepo("gh", ["api", "user"], {}, async () => undefined)).toBeUndefined();
  for (const url of ["https://gitlab.com/a/b.git", "../local/repo", "a/b"]) {
    expect(await resolveRepo("gh", ["pr", "view"], {}, async () => url)).toBeUndefined();
  }
  const other = await resolveRepo("gh", ["pr", "view"], { GH_REPO: "gitlab.com/a/b" }, origin).catch((error: Failure) => error.detail);
  expect(other).toBe("GH_REPO does not name a github.com repository as OWNER/REPO");
});
