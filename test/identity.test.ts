import { expect, test } from "bun:test";
import { detectHarness, detectIdentity, familyOfModel, reviewerEnv, sessionId } from "../src/identity.ts";

const CLAUDE = { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1" };
const AGY = { ANTIGRAVITY_AGENT: "1", ANTIGRAVITY_CONVERSATION_ID: "646cbdc7-b361" };

test("harnesses detect cleanly, IDE terminals stay human, nested harnesses return undefined", () => {
  expect(detectHarness({})).toBeUndefined();
  expect(detectHarness({ CLAUDECODE: "1" })).toBeUndefined();
  expect(detectHarness({ ANTIGRAVITY_AGENT: "1" })).toBeUndefined();
  expect(detectHarness(CLAUDE)).toBe("claude");
  expect(detectHarness({ CODEX_THREAD_ID: "t-1" })).toBe("codex");
  expect(detectHarness({ PI_SESSION_ID: "p-1" })).toBe("pi");
  expect(detectHarness({ OPENCODE_TERMINAL: "1" })).toBe("opencode");
  expect(detectHarness(AGY)).toBe("agy");
  expect(detectHarness({ ...CLAUDE, CODEX_THREAD_ID: "t-1" })).toBeUndefined();
});

test("familyOfModel maps claude/codex/gemini and refuses disagreements or multi-family prefixes", () => {
  expect(familyOfModel("claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("gpt-6.2-sol")).toBe("codex");
  expect(familyOfModel("gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google/gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google-vertex/gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google-vertex/claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("google-antigravity/claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("anthropic/gpt-6")).toBeUndefined();
  expect(familyOfModel("glm-4.6")).toBeUndefined();
});

test("sessionId and detectIdentity handle all harnesses", () => {
  expect(sessionId({ AGENT_GH_SESSION: "mine", ...CLAUDE, CLAUDE_CODE_SESSION_ID: "c1" })).toBe("mine");
  expect(sessionId(AGY)).toBe("646cbdc7-b361");
  expect(sessionId({ ANTIGRAVITY_CONVERSATION_ID: "646cbdc7-b361" })).toBeUndefined();
  expect(detectIdentity({ ...CLAUDE, ANTHROPIC_MODEL: "claude-opus-5-5", CLAUDE_EFFORT: "high", CLAUDE_CODE_SESSION_ID: "s1" })).toEqual({
    harness: "claude", family: "claude", model: "claude-opus-5-5", effort: "high", session: "s1",
  });
  expect(detectIdentity({ ...AGY, AGENT_GH_MODEL: "gemini-4-neon" })).toEqual({
    harness: "agy", family: "gemini", model: "gemini-4-neon", session: "646cbdc7-b361",
  });
});

test("reviewerEnv drops parent sessions and billing overrides but keeps subscription login settings", () => {
  expect(reviewerEnv({
    PATH: "/bin", CODEX_HOME: "/custom/codex", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_OAUTH_TOKEN: "tok",
    ANTHROPIC_API_KEY: "key", ANTHROPIC_AUTH_TOKEN: "tok", ANTHROPIC_BASE_URL: "url",
    OPENAI_API_KEY: "key", CODEX_API_KEY: "key", GEMINI_API_KEY: "key", GOOGLE_API_KEY: "key",
    CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1", CODEX_THREAD_ID: "t",
    ANTIGRAVITY_AGENT: "1", ANTIGRAVITY_CSRF_TOKEN: "sec", AGENT_GH_MODEL: "gemini-4-neon",
  })).toEqual({
    PATH: "/bin", CODEX_HOME: "/custom/codex", CLAUDE_CODE_OAUTH_TOKEN: "tok", MISE_QUIET: "1",
  });
});
