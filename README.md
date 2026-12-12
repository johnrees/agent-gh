# agent-gh

Get a second opinion on committed changes using a different coding CLI. Reviews run in a temporary clone on your machine. The selected CLI sends code to its model provider.

## Local review

Sign in to the CLIs you want to use. From this checkout, build with Bun and run a review without installing a hook or configuring GitHub.

```sh
bun run build
dist/agent-gh sweep --base HEAD~1
```

To put `agent-gh` in `~/.local/bin`, run `bun run install-local` with the Bun version in [`.bun-version`](.bun-version). Run these commands from a feature branch.

```sh
agent-gh sweep                     # review committed changes since the branch point
agent-gh sweep --reviewer claude   # choose a reviewer explicitly
agent-gh review --no-post          # also run configured checks locally
```

Neither command contacts GitHub for PR context. Both use the cached default branch (`origin/HEAD`, then main or master). Use `--base REF` to choose another. Uncommitted edits are excluded. An empty diff stops before contacting a reviewer.

By default, agent-gh picks the first installed reviewer outside the author families recorded in commit trailers, falling back to the current agent session. If neither identifies the author, the first installed CLI wins. Use `--reviewer` to override selection.

| Reviewer | Check your login or quota |
| --- | --- |
| codex | `codex login status` |
| claude | `claude auth status` |
| gemini | `agy usage` |

The runner strips common API keys and provider overrides. It requires a ChatGPT login for Codex and a claude.ai login for Claude. Gemini uses the local Antigravity account. Check your plan limits and paid overage settings separately.

## Checks and GitHub

Optionally add [`.github/agent-review.json`](.github/agent-review.json) to the base branch. Checks run against the reviewed commit in a separate clone with your user permissions. Only run checks on code you trust.

```sh
agent-gh review --pr 42 --no-post  # fetch PR context and run checks without posting
agent-gh review                    # post a comment if this branch has an open PR
```

Both commands review local `HEAD`. Posting requires the pushed PR head to match. Exit status is zero only when checks pass or are skipped and the reviewer approves. See `agent-gh --help` for all flags.

## Optional setup

- `agent-gh install` removes legacy v1 wiring and registers a global Git commit-msg hook (Git 2.53+). It adds agent trailers to agent commits and leaves human commits alone. Run `agent-gh doctor` to check setup.
- `agent-gh setup-repo OWNER/REPO --bot USER` requires admin access. It sets squash-only PRs, auto-merge and branch deletion, protects the default branch and `v*` tags with admin bypass, enables immutable releases, removes retired v1 checks and invites the bot with Write access. **Required approvals default to zero even on reruns.** Pass `--approvals 1` for human sign-off. If `GH_CONFIG_DIR` selects an admin login and the default `gh` login is the bot, the invitation is accepted automatically.
