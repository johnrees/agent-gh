import type { Env } from "./identity.ts";

export type GhResult = { readonly code: number; readonly stdout: string; readonly stderr: string };
export type SetupRepoIo = {
  readonly env: Env;
  readonly gh: (args: readonly string[], opts?: { readonly stdin?: string; readonly env?: Env }) => Promise<GhResult>;
  readonly print: (line: string) => void;
};
export type SetupRepoOptions = { readonly repo?: string; readonly bot?: string; readonly approvals?: number };

const USER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const isValidRepo = (r: string): boolean => {
  const [owner, name, extra] = r.split("/");
  return extra === undefined && !!owner && !!name && USER_RE.test(owner) && /^[A-Za-z0-9_.-]+$/.test(name) && name !== "." && name !== "..";
};
const TOKEN_VARS = ["GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;
const V1_STATUS_CHECKS = new Set(["agent-review", "agent-threads", "agent-hold"]);
export const REPO_SETTINGS = {
  allow_auto_merge: true,
  allow_squash_merge: true,
  allow_merge_commit: false,
  allow_rebase_merge: false,
  delete_branch_on_merge: true,
} as const;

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
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: true,
          allowed_merge_methods: ["squash"],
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

type RuleObj = { readonly type?: string; readonly parameters?: Record<string, unknown> };
type BypassActor = { readonly actor_id?: number; readonly actor_type?: string; readonly bypass_mode?: string };
type RefConditions = { readonly ref_name?: { readonly include?: readonly string[]; readonly exclude?: readonly string[] } };
type FullRuleset = {
  readonly id?: number;
  readonly name?: string;
  readonly target?: string;
  readonly enforcement?: string;
  readonly conditions?: RefConditions;
  readonly bypass_actors?: readonly BypassActor[];
  readonly rules?: readonly RuleObj[];
};

const stripV1Checks = (rules: readonly RuleObj[]): { readonly rules: RuleObj[]; readonly changed: boolean } => {
  let changed = false;
  const next = rules.flatMap((rule): RuleObj[] => {
    const req = rule.type === "required_status_checks" ? rule.parameters?.required_status_checks : undefined;
    if (!Array.isArray(req)) return [rule];
    const kept = (req as { context?: string }[]).filter((c) => !V1_STATUS_CHECKS.has(c.context ?? ""));
    if (kept.length === req.length) return [rule];
    changed = true;
    return kept.length > 0 ? [{ ...rule, parameters: { ...rule.parameters, required_status_checks: kept } }] : [];
  });
  return { rules: next, changed };
};

const mergeManagedRuleset = (cur: FullRuleset, spec: (typeof RULESETS)[number], approvals: number) => {
  const cleaned = stripV1Checks(cur.rules ?? []).rules;
  const byType = new Map<string, RuleObj>();
  const merged: RuleObj[] = [];
  for (const r of cleaned) {
    if (r.type) byType.set(r.type, r);
    merged.push(r);
  }
  for (const want of spec.rules) {
    const prev = byType.get(want.type);
    if (!prev) {
      merged.push(want.type === "pull_request" ? { ...want, parameters: { ...want.parameters, required_approving_review_count: approvals } } : want);
    } else if (want.type === "pull_request") {
      const p = prev.parameters ?? {};
      const nextRule: RuleObj = {
        ...prev,
        type: "pull_request",
        parameters: {
          ...p,
          required_approving_review_count: approvals,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: Boolean(p.require_code_owner_review),
          require_last_push_approval: Boolean(p.require_last_push_approval),
          required_review_thread_resolution: true,
          allowed_merge_methods: ["squash"],
        },
      };
      merged[merged.indexOf(prev)] = nextRule;
    }
  }
  const actors = [...(cur.bypass_actors ?? [])];
  for (const a of actors) {
    const isAdmin = (a.actor_type === "RepositoryRole" && a.actor_id === 5) || a.actor_type === "OrganizationAdmin";
    if (!isAdmin) {
      throw new Error(`ruleset "${spec.name}" grants bypass to ${a.actor_type ?? "unknown"}:${a.actor_id ?? "?"}; only Repository Admin bypass is allowed`);
    }
  }
  if (!actors.some((a) => a.actor_type === "RepositoryRole" && a.actor_id === 5)) {
    actors.push(...spec.bypass_actors);
  }
  const wantIncludes = spec.conditions.ref_name.include;
  const curRef = cur.conditions?.ref_name;
  if ((curRef?.exclude?.length ?? 0) > 0) {
    throw new Error(`ruleset "${spec.name}" has ref exclusions (${curRef!.exclude!.join(", ")}); remove them before running setup-repo`);
  }
  const include = [...new Set([...(curRef?.include ?? []), ...wantIncludes])];
  return {
    name: spec.name,
    target: spec.target,
    enforcement: spec.enforcement,
    conditions: { ...cur.conditions, ref_name: { include, exclude: [] } },
    bypass_actors: actors,
    rules: merged,
  };
};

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
  const approvals = options.approvals ?? 0;
  if (!Number.isSafeInteger(approvals) || approvals < 0 || approvals > 10) {
    throw new Error(`--approvals must be an integer from 0 to 10 (got ${options.approvals})`);
  }

  let repo: string;
  if (options.repo !== undefined) {
    repo = options.repo.trim();
  } else {
    repo = (await requireGh(io, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], "could not resolve repo")).trim();
  }
  if (!isValidRepo(repo)) throw new Error(`invalid repo "${repo}"; expected OWNER/REPO`);

  const adminLogin = (await requireGh(io, ["api", "user", "--jq", ".login"], "could not read GitHub user")).trim();
  const repoData = JSON.parse(await requireGh(io, ["api", `repos/${repo}`], `could not read ${repo}`)) as { permissions?: { admin?: boolean }; default_branch?: string };
  if (repoData.permissions?.admin !== true) {
    throw new Error(`admin access required on ${repo} (logged in as ${adminLogin}); run with GH_CONFIG_DIR=<admin-gh-dir> agent-gh setup-repo`);
  }

  const bEnv = botGhEnv(io.env);
  let botGhLogin: string | undefined;
  if (bEnv) {
    const r = await io.gh(["api", "user", "--jq", ".login"], { env: bEnv });
    if (r.code === 0 && r.stdout.trim()) botGhLogin = r.stdout.trim();
  }

  const bot = options.bot !== undefined
    ? options.bot.trim()
    : (botGhLogin && botGhLogin.toLowerCase() !== adminLogin.toLowerCase() ? botGhLogin : undefined);
  if (bot === undefined) throw new Error("pass --bot <username> (or run with GH_CONFIG_DIR=<admin-gh-dir> while default gh is logged in as the bot)");
  if (!USER_RE.test(bot)) throw new Error(`invalid GitHub username "${bot}"`);
  if (bot.toLowerCase() === adminLogin.toLowerCase()) throw new Error(`bot (${bot}) must differ from admin (${adminLogin})`);
  const canAccept = bEnv !== undefined && botGhLogin !== undefined && botGhLogin.toLowerCase() === bot.toLowerCase();

  // 1. Protect first (repo merge settings, rulesets, v1 check cleanup, immutable releases) before granting write access.
  await requireGh(io, ["api", "-X", "PATCH", `repos/${repo}`, "--input", "-"], `could not update merge settings on ${repo}`, { stdin: JSON.stringify(REPO_SETTINGS) });
  io.print("agent-gh: configured squash-only PRs, auto-merge, and delete branch on merge");

  const existing = flattenPages(
    await requireGh(io, ["api", "--paginate", "--slurp", `repos/${repo}/rulesets?includes_parents=false`], `could not list rulesets on ${repo}`),
  ) as { id?: number; name?: string; target?: string }[];

  const managedIds = new Set<number>();
  for (const spec of RULESETS) {
    const matches = existing.filter((r) => r.name === spec.name && r.target === spec.target && typeof r.id === "number");
    if (matches.length > 1) throw new Error(`multiple rulesets named "${spec.name}" (${spec.target}) on ${repo}; remove duplicates first`);
    const id = matches[0]?.id;
    if (id !== undefined) {
      managedIds.add(id);
      const cur = JSON.parse(await requireGh(io, ["api", `repos/${repo}/rulesets/${id}`], `could not read ruleset "${spec.name}"`)) as FullRuleset;
      const body = mergeManagedRuleset(cur, spec, approvals);
      await requireGh(io, ["api", "-X", "PUT", `repos/${repo}/rulesets/${id}`, "--input", "-"], `could not update ruleset "${spec.name}"`, { stdin: JSON.stringify(body) });
      io.print(`agent-gh: updated ruleset "${spec.name}"`);
    } else {
      const body = approvals === 0 ? spec : mergeManagedRuleset({}, spec, approvals);
      await requireGh(io, ["api", "-X", "POST", `repos/${repo}/rulesets`, "--input", "-"], `could not create ruleset "${spec.name}"`, { stdin: JSON.stringify(body) });
      io.print(`agent-gh: created ruleset "${spec.name}"`);
    }
  }

  // Strip retired v1 status checks (`agent-review`, `agent-threads`, `agent-hold`) from any pre-existing rulesets or classic protection.
  for (const r of existing) {
    if (typeof r.id !== "number" || managedIds.has(r.id) || r.target !== "branch") continue;
    const full = JSON.parse(await requireGh(io, ["api", `repos/${repo}/rulesets/${r.id}`], `could not read ruleset ${r.id}`)) as FullRuleset;
    const { rules: nextRules, changed } = stripV1Checks(full.rules ?? []);
    if (!changed) continue;
    if (nextRules.length === 0) {
      await requireGh(io, ["api", "-X", "DELETE", `repos/${repo}/rulesets/${r.id}`], `could not remove retired v1 ruleset "${full.name ?? r.id}"`);
      io.print(`agent-gh: removed retired v1 ruleset "${full.name ?? r.id}"`);
    } else {
      const body = {
        name: full.name,
        target: full.target,
        enforcement: full.enforcement,
        ...(full.conditions !== undefined ? { conditions: full.conditions } : {}),
        ...(full.bypass_actors !== undefined ? { bypass_actors: full.bypass_actors } : {}),
        rules: nextRules,
      };
      await requireGh(io, ["api", "-X", "PUT", `repos/${repo}/rulesets/${r.id}`, "--input", "-"], `could not clean v1 checks from ruleset "${full.name ?? r.id}"`, { stdin: JSON.stringify(body) });
      io.print(`agent-gh: removed retired v1 status checks from ruleset "${full.name ?? r.id}"`);
    }
  }

  const protectedBranches = flattenPages(
    await requireGh(io, ["api", "--paginate", "--slurp", `repos/${repo}/branches?protected=true`], `could not list protected branches on ${repo}`),
  ) as { name?: string }[];
  for (const b of protectedBranches) {
    if (!b.name) continue;
    const branchPath = `repos/${repo}/branches/${encodeURIComponent(b.name)}/protection/required_status_checks`;
    const prot = await io.gh(["api", branchPath]);
    if (prot.code !== 0) {
      if (!/\b404\b/.test(prot.stderr)) throw new Error(`could not read ${b.name} branch protection: ${prot.stderr.trim() || `gh exited with ${prot.code}`}`);
      continue;
    }
    if (!prot.stdout.trim()) continue;
    const data = JSON.parse(prot.stdout) as { strict?: boolean; checks?: { context: string; app_id?: number | null }[]; contexts?: string[] };
    const checks: { context: string; app_id?: number | null }[] = Array.isArray(data.checks) ? data.checks : (data.contexts ?? []).map((context) => ({ context }));
    const kept = checks.filter((c) => !V1_STATUS_CHECKS.has(c.context));
    if (kept.length < checks.length) {
      if (kept.length === 0) {
        await requireGh(io, ["api", "-X", "DELETE", branchPath], `could not remove retired v1 branch protection checks on ${b.name}`);
      } else {
        const payload = { strict: Boolean(data.strict), checks: kept.map((c) => ({ context: c.context, app_id: c.app_id ?? -1 })) };
        await requireGh(io, ["api", "-X", "PATCH", branchPath, "--input", "-"], `could not update branch protection checks on ${b.name}`, { stdin: JSON.stringify(payload) });
      }
      io.print(`agent-gh: removed retired v1 status checks from ${b.name} branch protection`);
    }
  }

  await requireGh(io, ["api", "-X", "PUT", `repos/${repo}/immutable-releases`], `could not enable immutable releases on ${repo}`);
  io.print("agent-gh: enabled immutable releases");

  // 2. Grant Write access last, auto-accept when default gh is the bot, and verify strict Write permission.
  const inviteOut = await requireGh(io, ["api", "-X", "PUT", `repos/${repo}/collaborators/${bot}`, "-f", "permission=push"], `could not invite ${bot} to ${repo}`);
  const createdInv = inviteOut.trim() ? (JSON.parse(inviteOut) as { id?: number; permissions?: string }) : undefined;
  let invited = typeof createdInv?.id === "number";

  const acceptInvite = async (inv: { id: number; permissions?: string }, botEnv: Env) => {
    if (inv.permissions !== "write") {
      await requireGh(io, ["api", "-X", "PATCH", `repos/${repo}/invitations/${inv.id}`, "-f", "permissions=write"], `could not set write permission on invite ${inv.id}`);
    }
    await requireGh(io, ["api", "-X", "PATCH", `user/repository_invitations/${inv.id}`], `could not accept invite ${inv.id}`, { env: botEnv });
    invited = false;
  };

  if (canAccept && bEnv) {
    if (typeof createdInv?.id === "number") {
      await acceptInvite({ id: createdInv.id, ...(createdInv.permissions !== undefined ? { permissions: createdInv.permissions } : {}) }, bEnv);
    } else {
      const invs = flattenPages(
        await requireGh(io, ["api", "--paginate", "--slurp", "user/repository_invitations"], "could not list bot invitations", { env: bEnv }),
      ) as { id?: number; permissions?: string; repository?: { full_name?: string } }[];
      for (const inv of invs) {
        if (typeof inv.id === "number" && inv.repository?.full_name?.toLowerCase() === repo.toLowerCase()) {
          await acceptInvite({ id: inv.id, ...(inv.permissions !== undefined ? { permissions: inv.permissions } : {}) }, bEnv);
        }
      }
    }
  } else if (!invited) {
    const pending = flattenPages(
      await requireGh(io, ["api", "--paginate", "--slurp", `repos/${repo}/invitations`], `could not list invitations on ${repo}`),
    ) as { id?: number; permissions?: string; invitee?: { login?: string } }[];
    for (const p of pending) {
      if (p.invitee?.login?.toLowerCase() === bot.toLowerCase()) {
        if (typeof p.id === "number" && p.permissions !== "write") {
          await requireGh(io, ["api", "-X", "PATCH", `repos/${repo}/invitations/${p.id}`, "-f", "permissions=write"], `could not set write permission on invite ${p.id}`);
        }
        invited = true;
      }
    }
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
