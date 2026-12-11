import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitMsg, hasMessage } from "../src/commit-msg.ts";

const tempMsg = (text: string) => {
  const dir = mkdtempSync(join(tmpdir(), "agent-gh-msg-"));
  const file = join(dir, "COMMIT_EDITMSG");
  writeFileSync(file, text);
  return { dir, file };
};

test("hasMessage ignores blank lines, comments, and anything after git -v scissors", () => {
  expect(hasMessage("# comment\n\n")).toBe(false);
  expect(hasMessage("\n# ------------------------ >8 ------------------------\ndiff --git a b\n")).toBe(false);
  expect(hasMessage("Fix bug\n# comment\n")).toBe(true);
});

test("commitMsg is a no-op outside an agent session and on empty messages", () => {
  const { dir, file } = tempMsg("Human commit\n");
  expect(commitMsg(file, {}, dir)).toBe(0);
  expect(readFileSync(file, "utf8")).toBe("Human commit\n");

  const empty = tempMsg("# just a comment\n");
  expect(commitMsg(empty.file, { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1" }, empty.dir)).toBe(0);
  expect(readFileSync(empty.file, "utf8")).toBe("# just a comment\n");
});

test("commitMsg adds Agent-* trailers and replaces stale ones on amend while keeping other trailers", () => {
  const { dir, file } = tempMsg("Fix widget\n\nSigned-off-by: Ada <ada@example.com>\n");
  expect(
    commitMsg(file, {
      CLAUDECODE: "1",
      CLAUDE_CODE_CHILD_SESSION: "1",
      ANTHROPIC_MODEL: "claude-opus-5-5",
      CLAUDE_EFFORT: "xhigh",
      CLAUDE_CODE_SESSION_ID: "sess-1",
    }, dir),
  ).toBe(0);
  const first = readFileSync(file, "utf8");
  expect(first).toContain("Signed-off-by: Ada <ada@example.com>");
  expect(first).toContain("Agent-Harness: claude");
  expect(first).toContain("Agent-Model: claude-opus-5-5");
  expect(first).toContain("Agent-Effort: xhigh");
  expect(first).toContain("Agent-Session: sess-1");

  // Amending from an agy session without effort replaces Agent-* trailers cleanly.
  expect(
    commitMsg(file, {
      ANTIGRAVITY_AGENT: "1",
      ANTIGRAVITY_CONVERSATION_ID: "conv-2",
      AGENT_GH_MODEL: "gemini-4-neon",
    }, dir),
  ).toBe(0);
  const second = readFileSync(file, "utf8");
  expect(second).toContain("Signed-off-by: Ada <ada@example.com>");
  expect(second).toContain("Agent-Harness: agy");
  expect(second).toContain("Agent-Model: gemini-4-neon");
  expect(second).toContain("Agent-Session: conv-2");
  expect(second).not.toContain("Agent-Effort");
  expect(second).not.toContain("claude-opus-5-5");
});
