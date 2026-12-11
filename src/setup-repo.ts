import type { Env } from "./identity.ts";

export type GhResult = { readonly code: number; readonly stdout: string; readonly stderr: string };
export type SetupRepoIo = {
  readonly env: Env;
  readonly gh: (args: readonly string[], opts?: { readonly stdin?: string; readonly env?: Env }) => Promise<GhResult>;
  readonly print: (line: string) => void;
};
export type SetupRepoOptions = { readonly repo?: string; readonly bot?: string };

const USER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const isValidRepo = (r: string): boolean => {
  const [owner, name, extra] = r.split("/");
  return extra === undefined && !!owner && !!name && USER_RE.test(owner) && /^[A-Za-z0-9_.-]+$/.test(name) && name !== "." && name !== "..";
};
const TOKEN_VARS = ["GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

export const RULESETS = [
  {
    name: "agent-gh: default branch",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: true,
        },
      },
    ],
  },
  {
    name: "agent-gh: release tags",
    target: "tag",
    enforcement: "active",
    conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
    rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
  },
] as const;

/** Builds an env for default `~/.config/gh` (bot) when `GH_CONFIG_DIR` points at an admin config dir. */
export const botGhEnv = (env: Env): Env | undefined => {
  if (!env.GH_CONFIG_DIR?.trim()) return undefined;
  const out: Record<string, string | undefined> = { ...env };
  for (const k of TOKEN_VARS) delete out[k];
  return out;
};

const flattenPages = (raw: string): unknown[] => {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) return [];
  return parsed.every((p) => Array.isArray(p)) ? (parsed as unknown[][]).flat() : parsed;
};

export const defaultSetupRepoIo = (env: Env): SetupRepoIo => ({
  env,
  gh: async (args, opts) => {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts?.env ?? env)) if (v !== undefined) clean[k] = v;
    try {
      const child = Bun.spawn(["gh", ...args], { env: clean, stdin: opts?.stdin !== undefined ? new Response(opts.stdin) : "ignore", stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { code, stdout, stderr };
    } catch {
      return { code: 127, stdout: "", stderr: "gh not found on PATH" };
    }
  },
  print: (l) => console.error(l),
});

const requireGh = async (io: SetupRepoIo, args: readonly string[], label: string, opts?: { readonly stdin?: string; readonly env?: Env }): Promise<string> => {
  const r = await io.gh(args, opts);
  if (r.code !== 0) throw new Error(`${label}: ${r.stderr.trim() || `gh exited with ${r.code}`}`);
  return r.stdout;
};

/**
 * `agent-gh setup-repo`: idempotently configures a GitHub repo for v2 —
 * protects default branch + `v*` tags (with Admin bypass) and enables immutable releases FIRST,
 * then invites the bot collaborator (Write) and auto-accepts if default `gh` is logged in as the bot.
 */
export const setupRepo = async (io: SetupRepoIo, options: SetupRepoOptions = {}): Promise<number> => {
  let repo = options.repo?.trim();
  if (!repo) {
    repo = (await requireGh(io, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], "could not resolve repo")).trim();
  }
  if (!isValidRepo(repo)) throw new Error(`invalid repo "${repo}"; expected OWNER/REPO`);

  const adminLogin = (await requireGh(io, ["api", "user", "--jq", ".login"], "could not read GitHub user")).trim();
  const repoData = JSON.parse(await requireGh(io, ["api", `repos/${repo}`], `could not read ${repo}`)) as { permissions?: { admin?: boolean } };
  if (repoData.permissions?.admin !== true) {
    throw new Error(`admin access required on ${repo} (logged in as ${adminLogin}); run with GH_CONFIG_DIR=<admin-gh-dir> agent-gh setup-repo`);
  }

  const bEnv = botGhEnv(io.env);
  let botGhLogin: string | undefined;
  if (bEnv) {
    const r = await io.gh(["api", "user", "--jq", ".login"], { env: bEnv });
    if (r.code === 0 && r.stdout.trim()) botGhLogin = r.stdout.trim();
  }

  const bot = options.bot?.trim() || (botGhLogin && botGhLogin.toLowerCase() !== adminLogin.toLowerCase() ? botGhLogin : undefined);
  if (!bot) throw new Error("pass --bot <username> (or run with GH_CONFIG_DIR=<admin-gh-dir> while default gh is logged in as the bot)");
  if (!USER_RE.test(bot)) throw new Error(`invalid GitHub username "${bot}"`);
  if (bot.toLowerCase() === adminLogin.toLowerCase()) throw new Error(`bot (${bot}) must differ from admin (${adminLogin})`);
  const canAccept = bEnv !== undefined && botGhLogin !== undefined && botGhLogin.toLowerCase() === bot.toLowerCase();

  // 1. Protect first (rulesets + immutable releases) before granting collaborator write access.
  const existing = flattenPages(
    await requireGh(io, ["api", "--paginate", "--slurp", `repos/${repo}/rulesets?includes_parents=false`], `could not list rulesets on ${repo}`),
  ) as { id?: number; name?: string; target?: string }[];

  for (const spec of RULESETS) {
    const matches = existing.filter((r) => r.name === spec.name && r.target === spec.target && typeof r.id === "number");
    if (matches.length > 1) throw new Error(`multiple rulesets named "${spec.name}" (${spec.target}) on ${repo}; remove duplicates first`);
    const id = matches[0]?.id;
    if (id !== undefined) {
      await requireGh(io, ["api", "-X", "PUT", `repos/${repo}/rulesets/${id}`, "--input", "-"], `could not update ruleset "${spec.name}"`, { stdin: JSON.stringify(spec) });
      io.print(`agent-gh: updated ruleset "${spec.name}"`);
    } else {
      await requireGh(io, ["api", "-X", "POST", `repos/${repo}/rulesets`, "--input", "-"], `could not create ruleset "${spec.name}"`, { stdin: JSON.stringify(spec) });
      io.print(`agent-gh: created ruleset "${spec.name}"`);
    }
  }

  await requireGh(io, ["api", "-X", "PUT", `repos/${repo}/immutable-releases`], `could not enable immutable releases on ${repo}`);
  io.print("agent-gh: enabled immutable releases");

  // 2. Grant Write access last, auto-accept when default gh is the bot, and verify strict Write permission.
  const inviteOut = await requireGh(io, ["api", "-X", "PUT", `repos/${repo}/collaborators/${bot}`, "-f", "permission=push"], `could not invite ${bot} to ${repo}`);
  const createdInv = inviteOut.trim() ? (JSON.parse(inviteOut) as { id?: number }) : undefined;
  let invited = typeof createdInv?.id === "number";

  if (canAccept) {
    if (typeof createdInv?.id === "number") {
      await requireGh(io, ["api", "-X", "PATCH", `user/repository_invitations/${createdInv.id}`], `could not accept invite ${createdInv.id}`, { env: bEnv });
      invited = false;
    } else {
      const invs = flattenPages(
        await requireGh(io, ["api", "--paginate", "--slurp", "user/repository_invitations"], "could not list bot invitations", { env: bEnv }),
      ) as { id?: number; repository?: { full_name?: string } }[];
      for (const inv of invs) {
        if (typeof inv.id === "number" && inv.repository?.full_name?.toLowerCase() === repo.toLowerCase()) {
          await requireGh(io, ["api", "-X", "PATCH", `user/repository_invitations/${inv.id}`], `could not accept invite ${inv.id}`, { env: bEnv });
          invited = false;
        }
      }
    }
  } else if (!invited) {
    const pending = flattenPages(
      await requireGh(io, ["api", "--paginate", "--slurp", `repos/${repo}/invitations`], `could not list invitations on ${repo}`),
    ) as { invitee?: { login?: string } }[];
    invited = pending.some((p) => p.invitee?.login?.toLowerCase() === bot.toLowerCase());
  }

  if (invited) {
    io.print(`agent-gh: invited ${bot} (write) — accept at https://github.com/notifications`);
  } else {
    const perm = JSON.parse(
      await requireGh(io, ["api", `repos/${repo}/collaborators/${bot}/permission`], `could not verify ${bot} permission on ${repo}`),
    ) as { permission?: string; role_name?: string };
    if (perm.permission !== "write" || (perm.role_name !== undefined && perm.role_name !== "write")) {
      throw new Error(`bot ${bot} has ${perm.role_name ?? perm.permission ?? "unknown"} access on ${repo} (expected write)`);
    }
    io.print(`agent-gh: collaborator ${bot} (write)`);
  }

  return 0;
};
