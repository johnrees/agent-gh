# agent-gh

Minimal tooling for coding agents working with GitHub:

1. **Local checks + read-only cross-model review** (`agent-gh review`, `agent-gh sweep`) using your local CLI subscriptions (`codex`, `claude`, `agy`) in clean throwaway clones — no CI minutes or API keys required.
2. **Commit attribution** (`agent-gh commit-msg`) via a global git hook that records `Agent-Harness`, `Agent-Model`, `Agent-Effort`, and `Agent-Session` trailers on agent commits while leaving human commits untouched.

GitHub itself handles repository access control via a **bot collaborator account** and native **branch/tag rulesets** — no `gh` PATH shims, no per-family GitHub Apps, and no custom Actions status workflows.

## Machine Setup

1. Create a GitHub machine account (explicitly allowed by GitHub's ToS for automation) with a classic PAT carrying only the `repo` scope (no `workflow` scope).
2. Log `gh` in as that bot on agent machines (or configure per-harness `GH_CONFIG_DIR` on a shared laptop) and route `git` pushes through that bot login over HTTPS so pushes never authenticate via your personal SSH key:
   ```sh
   gh auth login --git-protocol https
   gh auth setup-git
   ```
   On a shared machine where your own SSH keys exist, also ensure agent sessions push over HTTPS using the bot's `gh` credential helper rather than SSH (`git ls-remote` / a test branch push should authenticate as the bot, not your admin account). Keep `git config --global user.name` and `user.email` as your own identity so commits still credit your contribution graph while pushes and PRs come from the bot.
3. Install `agent-gh`:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/johnrees/agent-gh/main/install.sh | bash
   ```
   Or locally from a checkout: `bun run install-local && agent-gh install && agent-gh doctor`.

### Upgrading from v1

- Run `agent-gh install` (automatically removes the retired v1 global `hook.agent-gh-push` hook) and follow any `v1 cleanup` lines printed by `agent-gh doctor` (removing `~/.local/share/agent-gh/shims`, v1 `credential.https://github.com.helper`, and Claude's old `session-env` hook).
- In repositories that used v1's Actions workflows, remove retired `agent-review`, `agent-threads`, and `agent-hold` required status checks from branch rulesets before retiring the old workflow files.

## New Repo Setup

Setting up a new repository takes ~30 seconds:

1. **Invite the bot account** as a Collaborator (Write access, never Admin).
2. **Add GitHub Rulesets** (with **Repository Admin** on the bypass list so you keep full bypass while the bot is blocked):
   - **Branch ruleset (`main`):** require a PR, require conversation resolution, block force-push/delete, and optionally `CODEOWNERS` for sensitive paths (`.github/**`, `schema/**`).
   - **Tag ruleset (`v*`):** restrict create, update, and delete; enable **Immutable Releases** in repo settings.
3. **(Optional)** Add `.github/agent-review.json` if you want repo-specific checks or reviewer models (not required — `agent-gh review` works out of the box with defaults):
   ```json
   {
     "reviewers": {
       "codex": { "model": "gpt-6.2-sol" },
       "claude": { "model": "claude-opus-5-5" },
       "gemini": { "model": "gemini-4-neon" }
     },
     "effort": "high",
     "checks": ["bun test", "bun run typecheck"]
   }
   ```

## Commands

```text
agent-gh review [--pr N] [--issue N] [--base REF] [--reviewer F] [--effort E] [--no-post]
agent-gh sweep  [--base REF] [--reviewer F] [--effort E]
agent-gh commit-msg <file>
agent-gh install
agent-gh doctor
agent-gh --version
```

- **`review`** clones `HEAD` into a throwaway directory (`git clone --shared`), runs `checks` there, then runs the first configured reviewer from another model family than the author's, strictly read-only:
  - **Codex:** `sandbox_mode="read-only"`, `--ephemeral`, `--output-schema`.
  - **Claude:** `--restricted`, `--tools Read,Grep,Glob,Bash`, allowed only `git diff`/`log`/`show`, `--permission-mode dontAsk`.
  - **Gemini (`agy`):** `--mode plan`, `--settings` with `allow: []`, `deny: ["command(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)"]`, and `allowNonWorkspaceAccess: false`; removes `.agents`/`.agent`/`_agents`/`_agent`/`.agent-gh-review`, moves root `AGENTS.md`/`GEMINI.md` into `.agent-gh-review/` under non-rule names (so `agy` cannot expand `@[label](path)` includes outside the clone), and writes git outputs with `--no-ext-diff --no-textconv`. Never passes `--agent`. *(Known limit: `agy` has no setting to disable `search_web`.)*
  - If an open PR exists (and `--no-post` is not set), posts inline findings on diff lines and remaining findings in the review body via `gh api`. Exits `0` only if checks passed (or none configured) and verdict is `approve`.
- **`sweep`** runs a quick read-only bug sweep against `--base` without checks or GitHub posting.
- **`install`** configures git's global config-based `commit-msg` hook (git ≥ 2.53) and writes a short managed instructions block to installed harnesses (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, `~/.pi/agent/AGENTS.md`, and `~/.gemini/AGENTS.md` when `~/.gemini/antigravity-cli` exists).

## Harness Detection

| Harness | Environment Variables | Model / Effort |
|---|---|---|
| Claude Code | `CLAUDECODE=1` + `CLAUDE_CODE_CHILD_SESSION` | `ANTHROPIC_MODEL`, `CLAUDE_EFFORT` |
| Codex | `CODEX_THREAD_ID` or `CODEX_SESSION_ID` | `AGENT_GH_MODEL` (defaults to `codex`) |
| pi | `PI_SESSION_ID` | `PI_MODEL`, `PI_PROVIDER`, `PI_REASONING_LEVEL` |
| opencode | `OPENCODE_TERMINAL=1` | `AGENT_GH_MODEL` |
| Antigravity CLI (`agy`) | `ANTIGRAVITY_AGENT=1` + `ANTIGRAVITY_CONVERSATION_ID` | `AGENT_GH_MODEL` |
