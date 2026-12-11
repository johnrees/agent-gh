# agent-gh

Minimal tooling for coding agents working with GitHub:

1. **Local checks + read-only cross-model review** (`agent-gh review`, `agent-gh sweep`) using your local CLI subscriptions (`codex`, `claude`, `agy`) in clean throwaway clones — no CI minutes or API keys required.
2. **Commit attribution** (`agent-gh commit-msg`) via a global git hook that records `Agent-Harness`, `Agent-Model`, `Agent-Effort`, and `Agent-Session` trailers on agent commits while leaving human commits untouched.

GitHub itself handles access control via a **bot collaborator account** and native **branch/tag rulesets** — no `gh` PATH shims, no per-family GitHub Apps, and no custom Actions status workflows.

## Machine Setup

1. Create a GitHub machine account (allowed by GitHub's ToS for automation) with a classic PAT carrying only `repo` and `read:org` (no `workflow` scope).
2. Authenticate `gh` and HTTPS git pushes as that bot on agent machines (or per-harness `GH_CONFIG_DIR` on a shared laptop — ensure agent pushes use HTTPS via the bot's `gh` credential helper, never your personal SSH key):
   ```sh
   gh auth login --git-protocol https
   gh auth setup-git
   ```
   Keep `git config --global user.name` and `user.email` as your own identity so commits still credit your contribution graph while pushes and PRs come from the bot.
3. Install `agent-gh`:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/johnrees/agent-gh/main/install.sh | bash
   ```
   Or from a checkout: `bun run install-local && agent-gh install && agent-gh doctor`.

### Upgrading from v1

- Run `agent-gh install` (automatically removes retired v1 shims, shell rc PATH blocks, global `hook.agent-gh-push`, git `credential`/`pushInsteadOf`/`insteadOf` config, Claude's `session-env` hook, and v1 agent instruction blocks) and then `agent-gh doctor`. If you had `--agent-machine` git credentials, run `gh auth setup-git` afterwards.
- In repositories that used v1's Actions workflows, remove retired `agent-review`, `agent-threads`, and `agent-hold` required status checks from branch rulesets.

## New Repo Setup

Run `agent-gh setup-repo` as the repo admin (e.g. via `GH_CONFIG_DIR=~/.config/gh-john` while default `gh` stays on the bot):

```sh
GH_CONFIG_DIR=~/.config/gh-john agent-gh setup-repo [OWNER/REPO] [--bot USER] [--approvals N]
```

This idempotently configures new repos and migrates existing v1 repos (protecting the repo first and inviting the bot last):
1. **Merge settings:** enables auto-merge, squash-only PRs (disables merge commits and rebase merges), and automatic head-branch deletion on merge.
2. **Branch ruleset (`~DEFAULT_BRANCH`):** requires a squash PR (0 approvals by default for autonomous orchestrator merges — pass `--approvals 1` if you want human sign-off; dismisses stale reviews on push; requires conversation resolution), blocks force-push/delete, with **Repository Admin** bypass. Also removes retired v1 required status checks (`agent-review`, `agent-threads`, `agent-hold`) from existing rulesets and classic branch protection while preserving other checks.
3. **Tag ruleset (`v*`):** restricts create, update, and delete (with **Repository Admin** bypass) and enables **Immutable Releases**.
4. **Collaborator:** invites the bot with Write access (never Admin), auto-accepting the invite when default `gh` is logged in as the bot.
5. **(Optional)** Add `.github/agent-review.json` if you want repo-specific checks or reviewer models (`agent-gh review` works without it using defaults):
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
agent-gh review [--pr N] [--issue N] [--base REF] [--reviewer F] [--model M] [--effort E] [--no-checks] [--no-post]
agent-gh sweep  [--base REF] [--reviewer F] [--model M] [--effort E]   (alias: review --no-checks --no-post)
agent-gh commit-msg <file>
agent-gh install
agent-gh doctor
agent-gh setup-repo [OWNER/REPO] [--bot USER] [--approvals N]
agent-gh --version
```

- **`review`** clones `HEAD` into a throwaway directory (`git clone --shared`), runs `checks` from the trusted base branch config, then runs the first installed reviewer from another family than the author's, strictly read-only:
  - **Codex:** `sandbox_mode="read-only"`, `--ephemeral`.
  - **Claude:** `--restricted`, `--tools Read,Grep,Glob,Bash`, allowed only `git diff`/`log`/`show`, `--permission-mode dontAsk`.
  - **Gemini (`agy`):** `--mode plan`, `--settings` with `allow: []`, `deny: ["command(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)"]`, and `allowNonWorkspaceAccess: false`; strips `.agents`/`.agent`/`_agents`/`_agent`/`.agent-gh-review`, relocates root `AGENTS.md`/`GEMINI.md` under `.agent-gh-review/` (so `agy` cannot expand `@[label](path)` includes outside the clone), and writes git outputs with `--no-ext-diff --no-textconv`. Never passes `--agent`. *(Known limit: `agy` has no setting to disable `search_web`.)*
  - If an open PR exists (and `--no-post` is not set), posts a commit-pinned `COMMENT` review via `gh api` (falling back to `gh pr review --comment`). Exits `0` only if checks passed (or skipped) and the verdict is `VERDICT: approve`.
