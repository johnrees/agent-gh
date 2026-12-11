import { expect, test } from "bun:test";
import { detectHarness, detectIdentity, familyOfHost, familyOfModel, familyOfProvider, reviewerEnv, sessionId } from "../src/identity.ts";

const CLAUDE = { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1" };
const AGY = { ANTIGRAVITY_AGENT: "1", ANTIGRAVITY_CONVERSATION_ID: "646cbdc7-b361" };

test("harnesses are detected from their tool env vars, and IDE terminals alone stay human", () => {
  expect(detectHarness({})).toBeUndefined();
  expect(detectHarness({ CLAUDECODE: "1" })).toBeUndefined();
  expect(detectHarness({ ANTIGRAVITY_AGENT: "1" })).toBeUndefined();
  expect(detectHarness({ ANTIGRAVITY_CONVERSATION_ID: "abc" })).toBeUndefined();
  expect(detectHarness(CLAUDE)).toBe("claude");
  expect(detectHarness({ CODEX_THREAD_ID: "t-1" })).toBe("codex");
  expect(detectHarness({ CODEX_SESSION_ID: "s-1" })).toBe("codex");
  expect(detectHarness({ PI_SESSION_ID: "p-1" })).toBe("pi");
  expect(detectHarness({ OPENCODE_TERMINAL: "1" })).toBe("opencode");
  expect(detectHarness(AGY)).toBe("agy");
  expect(detectHarness({ AGENT_GH_HARNESS: "agy" })).toBe("agy");
  // Nested harnesses return undefined rather than mis-attributing to the outer one.
  expect(detectHarness({ ...CLAUDE, CODEX_THREAD_ID: "t-1" })).toBeUndefined();
});

test("model ids, vendors, providers, and hosts map cleanly to families", () => {
  expect(familyOfModel("claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("gpt-6.2-sol")).toBe("codex");
  expect(familyOfModel("o3-mini")).toBe("codex");
  expect(familyOfModel("gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google/gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google-vertex/gemini-4-neon")).toBe("gemini");
  expect(familyOfModel("google-vertex/claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("google-antigravity/claude-opus-5-5")).toBe("claude");
  expect(familyOfModel("anthropic/gpt-6")).toBeUndefined();
  expect(familyOfModel("glm-4.6")).toBeUndefined();
  expect(familyOfProvider("google-gemini-cli")).toBe("gemini");
  expect(familyOfProvider("google-vertex")).toBeUndefined();
  expect(familyOfProvider("google-antigravity")).toBeUndefined();
  expect(familyOfHost("generativelanguage.googleapis.com")).toBe("gemini");
});

test("sessionId respects AGENT_GH_SESSION and gates agy conversation id on ANTIGRAVITY_AGENT=1", () => {
  expect(sessionId({ AGENT_GH_SESSION: "mine", CLAUDE_CODE_SESSION_ID: "c1" })).toBe("mine");
  expect(sessionId({ CLAUDE_CODE_SESSION_ID: "c1" })).toBe("c1");
  expect(sessionId(AGY)).toBe("646cbdc7-b361");
  expect(sessionId({ ANTIGRAVITY_CONVERSATION_ID: "646cbdc7-b361" })).toBeUndefined();
  expect(sessionId({ CLAUDE_CODE_SESSION_ID: "bad space" })).toBeUndefined();
});

test("detectIdentity resolves harness, family, model, effort, and session", () => {
  expect(detectIdentity({})).toBeUndefined();
  expect(detectIdentity({ ...CLAUDE, ANTHROPIC_MODEL: "claude-opus-5-5", CLAUDE_EFFORT: "high", CLAUDE_CODE_SESSION_ID: "s1" })).toEqual({
    harness: "claude", family: "claude", model: "claude-opus-5-5", effort: "high", session: "s1",
  });
  expect(detectIdentity({ ...AGY, AGENT_GH_MODEL: "gemini-4-neon" })).toEqual({
    harness: "agy", family: "gemini", model: "gemini-4-neon", session: "646cbdc7-b361",
  });
  expect(detectIdentity({ ...AGY, AGENT_GH_MODEL: "claude-opus-5-5" })?.family).toBe("claude");
  // Even without AGENT_GH_MODEL, agy still records harness and session.
  expect(detectIdentity(AGY)).toEqual({ harness: "agy", session: "646cbdc7-b361" });
});

test("reviewerEnv strips parent session vars while preserving reviewer auth/home config", () => {
  const env = reviewerEnv({
    PATH: "/bin",
    HOME: "/h",
    CODEX_HOME: "/custom/codex",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_OAUTH_TOKEN: "tok",
    CLAUDECODE: "1",
    CLAUDE_CODE_CHILD_SESSION: "1",
    CLAUDE_CODE_SESSION_ID: "s",
    CODEX_THREAD_ID: "t",
    PI_SESSION_ID: "p",
    OPENCODE_TERMINAL: "1",
    ANTIGRAVITY_AGENT: "1",
    ANTIGRAVITY_CSRF_TOKEN: "secret",
    ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:9",
    AGENT_GH_MODEL: "gemini-4-neon",
  });
  expect(env).toEqual({
    PATH: "/bin",
    HOME: "/h",
    CODEX_HOME: "/custom/codex",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_OAUTH_TOKEN: "tok",
    MISE_QUIET: "1",
  });
});
