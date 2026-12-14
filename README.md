# agent-gh

Get a second opinion on committed changes using a different coding CLI. Reviews run in a temporary clone on your machine. The selected CLI sends code to its model provider.

## Review before pushing

Sign in to your coding CLIs. From this checkout, run `bun run install-local` with the Bun version in [`.bun-version`](.bun-version) to install `~/.local/bin/agent-gh`. No hook or GitHub setup is required for local review.

Commit your changes on a feature branch. Run `agent-gh review` for configured checks and one cross-model review of local `HEAD`.

For PRs from the current branch to the default branch on `origin`, you can save the whole sequence as a GitHub CLI alias.

```sh
gh alias set submit '!git fetch origin && agent-gh review && git push -u origin HEAD && gh pr create "$@"'
gh submit --fill
```

`gh submit` stops before pushing if checks fail, the reviewer doesn't approve or the commit changes during review. Fix any findings, commit and rerun. Direct `git push` and `gh pr create` commands bypass the alias. For other PR targets, run `agent-gh review --base origin/BRANCH` before pushing instead.

Use `agent-gh sweep` for optional early feedback without checks. Both commands use the cached default branch (`origin/HEAD`, then main or master). Override it with `--base REF`. Uncommitted edits are excluded.

By default, agent-gh picks the first installed reviewer outside the author families recorded in commit trailers, falling back to the current agent session. If neither identifies the author, the first installed CLI wins. Use `--reviewer` to override selection.

| Reviewer | Check your login or quota |
| --- | --- |
| codex | `codex login status` |
| claude | `claude auth status` |
| gemini | `agy login --status`, `agy usage` |

The runner strips common API keys and provider overrides. It requires a ChatGPT login for Codex, a claude.ai login for Claude and a Google OAuth login for Gemini. Check your plan limits and paid overage settings separately.

## Checks and GitHub

Optionally add [`.github/agent-review.json`](.github/agent-review.json) to the base branch. Checks run against the reviewed commit in a separate clone with your user permissions. Only run checks on code you trust.

Checks use the same environment filtering as reviewers. They don't inherit `ANTHROPIC_*`, `OPENAI_*`, `CLAUDE_CODE_USE_*`, `CODEX_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY` or `GOOGLE_GENAI_USE_VERTEXAI`. Run tests that require those variables separately.

```sh
agent-gh review --pr 42          # include PR context, keep the result local
agent-gh review --pr 42 --post   # also post a review comment
```

Only `--post` publishes a review. It requires a matching open PR and defaults to the current branch's PR. See `agent-gh --help` for all flags.

## Optional setup

- `agent-gh install` removes legacy v1 wiring and registers a global Git commit-msg hook (Git 2.53+). It adds agent trailers to agent commits and leaves human commits alone. Run `agent-gh doctor` to check setup.
- `agent-gh setup-repo OWNER/REPO --bot USER` requires admin access. It sets squash-only PRs, auto-merge and branch deletion, protects the default branch and `v*` tags with admin bypass, enables immutable releases, removes retired v1 checks and invites the bot with Write access. **Required approvals default to zero even on reruns.** Pass `--approvals 1` for human sign-off. If `GH_CONFIG_DIR` selects an admin login and the default `gh` login is the bot, the invitation is accepted automatically.
