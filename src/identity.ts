export type Env = Readonly<Record<string, string | undefined>>;

export type Identity = {
  readonly harness: string;
  readonly family?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly session?: string;
};

const set = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";
const WORD = /^[A-Za-z0-9._:-]+$/;

/** Maps a model id (bare or `vendor/id`) to claude, codex, or gemini. Disagreement returns undefined. */
export const familyOfModel = (model: string): string | undefined => {
  const parts = model.trim().toLowerCase().split("/");
  const id = parts.at(-1) ?? "";
  const prefix = parts.length > 1 ? parts.at(-2) : undefined;
  const byId = /^claude-/.test(id) ? "claude"
    : /^(gpt-|o[134](-|$)|codex-|chatgpt-)/.test(id) ? "codex"
    : /^gemini-/.test(id) ? "gemini"
    : undefined;
  // Exclude google-vertex / google-antigravity since they also serve Claude.
  const byPrefix = prefix === "anthropic" ? "claude"
    : prefix === "openai" || prefix === "openai-codex" ? "codex"
    : prefix === "google" || prefix === "google-gemini-cli" ? "gemini"
    : undefined;
  if (byId && byPrefix && byId !== byPrefix) return undefined;
  return byId ?? byPrefix;
};

/** Detects the running agent harness; returns undefined in a person's shell or when multiple harnesses collide. */
export const detectHarness = (env: Env): string | undefined => {
  const matched: string[] = [];
  if (env.CLAUDECODE === "1" && set(env.CLAUDE_CODE_CHILD_SESSION)) matched.push("claude");
  if (set(env.CODEX_THREAD_ID) || set(env.CODEX_SESSION_ID)) matched.push("codex");
  if (set(env.PI_SESSION_ID)) matched.push("pi");
  if (env.OPENCODE_TERMINAL === "1") matched.push("opencode");
  if (env.ANTIGRAVITY_AGENT === "1" && set(env.ANTIGRAVITY_CONVERSATION_ID)) matched.push("agy");
  if (matched.length > 1) return undefined;
  if (matched.length === 1) return matched[0];
  return set(env.AGENT_GH_HARNESS) && WORD.test(env.AGENT_GH_HARNESS.trim()) ? env.AGENT_GH_HARNESS.trim() : undefined;
};

export const sessionId = (env: Env, harness?: string): string | undefined => {
  const ok = (raw: string | undefined) => (raw && WORD.test(raw.trim()) ? raw.trim() : undefined);
  const explicit = ok(env.AGENT_GH_SESSION);
  if (explicit) return explicit;
  const h = harness ?? detectHarness(env);
  if (h === "claude") return ok(env.CLAUDE_CODE_SESSION_ID);
  if (h === "codex") return ok(env.CODEX_THREAD_ID) ?? ok(env.CODEX_SESSION_ID);
  if (h === "pi") return ok(env.PI_SESSION_ID);
  if (h === "agy") return env.ANTIGRAVITY_AGENT === "1" ? ok(env.ANTIGRAVITY_CONVERSATION_ID) : undefined;
  return undefined;
};

/** Best-effort identity for the current agent session, or undefined in a person's shell. */
export const detectIdentity = (env: Env): Identity | undefined => {
  const harness = detectHarness(env);
  if (!harness) return undefined;
  const session = sessionId(env, harness);
  const model = (
    harness === "claude" ? (set(env.ANTHROPIC_MODEL) ? env.ANTHROPIC_MODEL : env.AGENT_GH_MODEL)
    : harness === "pi" ? (set(env.PI_MODEL) ? env.PI_MODEL : env.AGENT_GH_MODEL)
    : env.AGENT_GH_MODEL
  )?.trim() || undefined;
  const family = (model ? familyOfModel(model) : undefined)
    ?? (harness === "claude" && !set(env.ANTHROPIC_BASE_URL) ? "claude" : harness === "codex" ? "codex" : undefined);
  const effort = (
    harness === "claude" ? (set(env.CLAUDE_EFFORT) ? env.CLAUDE_EFFORT : env.AGENT_GH_EFFORT)
    : harness === "pi" ? (set(env.PI_REASONING_LEVEL) ? env.PI_REASONING_LEVEL : env.AGENT_GH_EFFORT)
    : env.AGENT_GH_EFFORT
  )?.trim() || undefined;
  return { harness, ...(family ? { family } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(session ? { session } : {}) };
};

// Keep CLI login locations, but never forward parent sessions or API billing overrides.
const DROP_PREFIXES = ["AGENT_GH_", "ANTIGRAVITY_", "ANTHROPIC_", "OPENAI_", "CLAUDE_CODE_USE_"];
const DROP_EXACT = new Set([
  "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI",
  "CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_EFFORT",
  "CODEX_THREAD_ID", "CODEX_SESSION_ID", "PI_SESSION_ID", "PI_SESSION_FILE",
  "PI_MODEL", "PI_PROVIDER", "PI_REASONING_LEVEL", "OPENCODE_TERMINAL",
]);

export const reviewerEnv = (env: Env): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && !DROP_EXACT.has(k) && !DROP_PREFIXES.some((p) => k.startsWith(p))) out[k] = v;
  }
  out.MISE_QUIET = "1";
  return out;
};
