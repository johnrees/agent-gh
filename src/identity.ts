export type Env = Readonly<Record<string, string | undefined>>;

export type Identity = {
  readonly harness: string;
  readonly family?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly session?: string;
};

type Family = {
  readonly name: string;
  readonly models: RegExp;
  readonly vendors: readonly string[];
  readonly providers: readonly string[];
  readonly hosts: readonly string[];
};

export const FAMILIES: readonly Family[] = [
  { name: "claude", models: /^claude-/, vendors: ["anthropic"], providers: ["anthropic"], hosts: ["api.anthropic.com"] },
  { name: "codex", models: /^(gpt-|o[134](-|$)|codex-|chatgpt-)/, vendors: ["openai"], providers: ["openai", "openai-codex"], hosts: ["api.openai.com", "chatgpt.com"] },
  // Not google-antigravity or google-vertex, which also serve Claude and others; a `gemini-` id on them is still gemini's.
  { name: "gemini", models: /^gemini-/, vendors: ["google"], providers: ["google", "google-gemini-cli"], hosts: ["generativelanguage.googleapis.com"] },
  { name: "deepseek", models: /^deepseek-/, vendors: ["deepseek"], providers: ["deepseek"], hosts: ["api.deepseek.com"] },
  { name: "kimi", models: /^(kimi-|moonshot-)/, vendors: ["moonshotai", "moonshot"], providers: ["moonshotai", "moonshotai-cn", "kimi-coding", "moonshot"], hosts: ["api.moonshot.ai", "api.moonshot.cn", "api.kimi.com"] },
  { name: "qwen", models: /^qwen/, vendors: ["qwen", "alibaba"], providers: ["alibaba", "dashscope", "qwen"], hosts: ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"] },
];

const set = (value: string | undefined): value is string => value !== undefined && value.trim() !== "";
const lower = (value: string): string => value.trim().toLowerCase();
const WORD = /^[A-Za-z0-9._:-]+$/;

/** Maps a bare model id, `vendor/id`, or `provider/id` to a model family. Disagreement returns undefined. */
export const familyOfModel = (model: string): string | undefined => {
  const parts = lower(model).split("/");
  const id = parts.at(-1) ?? "";
  const byId = FAMILIES.find((f) => f.models.test(id))?.name;
  const prefix = parts.length > 1 ? parts.at(-2) : undefined;
  const byPrefix = prefix === undefined ? undefined : FAMILIES.find((f) => f.vendors.includes(prefix) || f.providers.includes(prefix))?.name;
  if (byId !== undefined && byPrefix !== undefined && byId !== byPrefix) return undefined;
  return byId ?? byPrefix;
};

export const familyOfProvider = (provider: string): string | undefined =>
  FAMILIES.find((f) => f.providers.includes(lower(provider)))?.name;

export const familyOfHost = (host: string): string | undefined =>
  FAMILIES.find((f) => f.hosts.includes(lower(host)))?.name;

const hostOf = (raw: string | undefined): string | undefined => {
  if (!set(raw)) return undefined;
  try {
    return new URL(raw.trim()).hostname.toLowerCase();
  } catch {
    return undefined;
  }
};

/** Detects the running agent harness from environment variables; returns undefined in a person's shell or when multiple harnesses collide. */
export const detectHarness = (env: Env): string | undefined => {
  const matched: string[] = [];
  if (env.CLAUDECODE === "1" && set(env.CLAUDE_CODE_CHILD_SESSION)) matched.push("claude");
  if (set(env.CODEX_THREAD_ID) || set(env.CODEX_SESSION_ID)) matched.push("codex");
  if (set(env.PI_SESSION_ID)) matched.push("pi");
  if (env.OPENCODE_TERMINAL === "1") matched.push("opencode");
  if (env.ANTIGRAVITY_AGENT === "1" && set(env.ANTIGRAVITY_CONVERSATION_ID)) matched.push("agy");
  if (matched.length > 1) return undefined;
  if (matched.length === 1) return matched[0];
  if (set(env.AGENT_GH_HARNESS) && WORD.test(env.AGENT_GH_HARNESS.trim())) return env.AGENT_GH_HARNESS.trim();
  return undefined;
};

/** Session id from `AGENT_GH_SESSION` or the detected harness's own variable. */
export const sessionId = (env: Env, harness?: string): string | undefined => {
  const pick = (raw: string | undefined) => {
    const v = raw?.trim();
    return v !== undefined && WORD.test(v) ? v : undefined;
  };
  const explicit = pick(env.AGENT_GH_SESSION);
  if (explicit !== undefined) return explicit;
  const active = harness ?? detectHarness(env);
  if (active === "claude") return pick(env.CLAUDE_CODE_SESSION_ID);
  if (active === "codex") return pick(env.CODEX_THREAD_ID) ?? pick(env.CODEX_SESSION_ID);
  if (active === "pi") return pick(env.PI_SESSION_ID);
  if (active === "agy") return env.ANTIGRAVITY_AGENT === "1" ? pick(env.ANTIGRAVITY_CONVERSATION_ID) : undefined;
  // Direct fallback when caller passes only a single session var (e.g. unit tests).
  return pick(env.CLAUDE_CODE_SESSION_ID) ?? pick(env.CODEX_THREAD_ID) ?? pick(env.CODEX_SESSION_ID) ?? pick(env.PI_SESSION_ID) ?? (env.ANTIGRAVITY_AGENT === "1" ? pick(env.ANTIGRAVITY_CONVERSATION_ID) : undefined);
};

/** Best-effort identity for the current agent session, or undefined in a person's shell. */
export const detectIdentity = (env: Env): Identity | undefined => {
  const harness = detectHarness(env);
  if (harness === undefined) return undefined;
  const session = sessionId(env, harness);
  let model: string | undefined;
  let family: string | undefined;
  let effort: string | undefined;

  if (harness === "claude") {
    model = (set(env.ANTHROPIC_MODEL) ? env.ANTHROPIC_MODEL : env.AGENT_GH_MODEL)?.trim();
    const host = hostOf(env.ANTHROPIC_BASE_URL);
    family = (model ? familyOfModel(model) : undefined) ?? (host ? familyOfHost(host) : "claude");
    effort = (set(env.CLAUDE_EFFORT) ? env.CLAUDE_EFFORT : env.AGENT_GH_EFFORT)?.trim();
  } else if (harness === "codex") {
    model = set(env.AGENT_GH_MODEL) ? env.AGENT_GH_MODEL.trim() : undefined;
    family = (model ? familyOfModel(model) : undefined) ?? "codex";
    effort = set(env.AGENT_GH_EFFORT) ? env.AGENT_GH_EFFORT.trim() : undefined;
  } else if (harness === "pi") {
    model = (set(env.PI_MODEL) ? env.PI_MODEL : env.AGENT_GH_MODEL)?.trim();
    const provider = set(env.PI_PROVIDER) ? env.PI_PROVIDER.trim() : undefined;
    family = (model ? familyOfModel(model) : undefined) ?? (provider ? familyOfProvider(provider) : undefined);
    effort = (set(env.PI_REASONING_LEVEL) ? env.PI_REASONING_LEVEL : env.AGENT_GH_EFFORT)?.trim();
  } else {
    model = set(env.AGENT_GH_MODEL) ? env.AGENT_GH_MODEL.trim() : undefined;
    const provider = set(env.AGENT_GH_PROVIDER) ? env.AGENT_GH_PROVIDER.trim() : undefined;
    family = (model ? familyOfModel(model) : undefined) ?? (provider ? familyOfProvider(provider) : undefined);
    effort = set(env.AGENT_GH_EFFORT) ? env.AGENT_GH_EFFORT.trim() : undefined;
  }

  return {
    harness,
    ...(family ? { family } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(session ? { session } : {}),
  };
};

// Strip only parent session markers (not auth/config vars like CODEX_HOME, CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_OAUTH_TOKEN).
const SESSION_PREFIXES = ["AGENT_GH_", "ANTIGRAVITY_"];
const SESSION_EXACT = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_EFFORT",
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "PI_MODEL",
  "PI_PROVIDER",
  "PI_REASONING_LEVEL",
  "OPENCODE_TERMINAL",
]);

/** Caller environment without parent session variables, preserving reviewer auth/home config (e.g. CODEX_HOME). */
export const reviewerEnv = (env: Env): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SESSION_EXACT.has(name) || SESSION_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    out[name] = value;
  }
  out.MISE_QUIET = "1";
  return out;
};
