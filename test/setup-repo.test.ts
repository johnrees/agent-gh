import { expect, test } from "bun:test";
import { botGhEnv, REPO_SETTINGS, RULESETS, setupRepo, type SetupRepoIo } from "../src/setup-repo.ts";

test("botGhEnv strips GH_CONFIG_DIR and token overrides only when GH_CONFIG_DIR is set", () => {
  expect(botGhEnv({ PATH: "/usr/bin" })).toBeUndefined();
  expect(botGhEnv({ PATH: "/usr/bin", GH_CONFIG_DIR: "/tmp/gh-john", GH_TOKEN: "secret", GITHUB_TOKEN: "secret2" })).toEqual({ PATH: "/usr/bin" });
});

test("setupRepo sets squash+auto-merge, protects first, creates rulesets + immutable releases, then invites and auto-accepts bot", async () => {
  const calls: { args: readonly string[]; stdin?: string; isBot: boolean }[] = [];
  const logs: string[] = [];

  const io: SetupRepoIo = {
    env: { GH_CONFIG_DIR: "/tmp/gh-john", GH_TOKEN: "admin-tok" },
    gh: async (args, opts) => {
      const isBot = opts?.env !== undefined && opts.env.GH_CONFIG_DIR === undefined;
      calls.push({ args, ...(opts?.stdin !== undefined ? { stdin: opts.stdin } : {}), isBot });
      if (isBot && args[0] === "api" && args[1] === "user") return { code: 0, stdout: "johnreesbot\n", stderr: "" };
      if (isBot && args[0] === "api" && args[2] === "PATCH" && args[3] === "user/repository_invitations/99") return { code: 0, stdout: "", stderr: "" };
      if (!isBot && args[0] === "repo" && args[1] === "view") return { code: 0, stdout: "johnrees/widget\n", stderr: "" };
      if (!isBot && args[0] === "api" && args[1] === "user") return { code: 0, stdout: "johnrees\n", stderr: "" };
      if (!isBot && args[0] === "api" && args[1] === "repos/johnrees/widget") return { code: 0, stdout: JSON.stringify({ permissions: { admin: true }, default_branch: "main" }), stderr: "" };
      if (!isBot && args[2] === "PATCH" && args[3] === "repos/johnrees/widget") return { code: 0, stdout: "{}", stderr: "" };
      if (!isBot && args[3] === "repos/johnrees/widget/rulesets?includes_parents=false") return { code: 0, stdout: "[[]]", stderr: "" };
      if (!isBot && args[2] === "POST" && args[3] === "repos/johnrees/widget/rulesets") return { code: 0, stdout: "{}", stderr: "" };
      if (!isBot && args[3] === "repos/johnrees/widget/branches?protected=true") return { code: 0, stdout: "[[]]", stderr: "" };
      if (!isBot && args[2] === "PUT" && args[3] === "repos/johnrees/widget/immutable-releases") return { code: 0, stdout: "", stderr: "" };
      if (!isBot && args[2] === "PUT" && args[3] === "repos/johnrees/widget/collaborators/johnreesbot") return { code: 0, stdout: JSON.stringify({ id: 99, permissions: "write" }), stderr: "" };
      if (!isBot && args[1] === "repos/johnrees/widget/collaborators/johnreesbot/permission") return { code: 0, stdout: JSON.stringify({ permission: "write", role_name: "write" }), stderr: "" };
      return { code: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
    },
    print: (l) => logs.push(l),
  };

  expect(await setupRepo(io)).toBe(0);
  const endpoints = calls.map((c) => c.args.join(" "));
  const mergeSettings = endpoints.findIndex((e) => e.includes("PATCH repos/johnrees/widget "));
  const firstRuleset = endpoints.findIndex((e) => e.includes("POST repos/johnrees/widget/rulesets"));
  const immutable = endpoints.findIndex((e) => e.includes("PUT repos/johnrees/widget/immutable-releases"));
  const invite = endpoints.findIndex((e) => e.includes("PUT repos/johnrees/widget/collaborators/johnreesbot"));
  const accept = endpoints.findIndex((e) => e.includes("PATCH user/repository_invitations/99"));
  expect(mergeSettings).toBeGreaterThan(-1);
  expect(firstRuleset).toBeGreaterThan(mergeSettings);
  expect(immutable).toBeGreaterThan(firstRuleset);
  expect(invite).toBeGreaterThan(immutable);
  expect(accept).toBeGreaterThan(invite);

  expect(JSON.parse(calls[mergeSettings]?.stdin ?? "{}")).toEqual(REPO_SETTINGS);
  const posted = calls.filter((c) => c.args[2] === "POST" && c.args[3] === "repos/johnrees/widget/rulesets").map((c) => JSON.parse(c.stdin ?? "{}"));
  expect(posted).toEqual([...RULESETS]);
  expect(logs).toContain("agent-gh: configured squash-only PRs, auto-merge, and delete branch on merge");
  expect(logs).toContain('agent-gh: created ruleset "agent-gh: default branch"');
  expect(logs).toContain('agent-gh: created ruleset "agent-gh: release tags"');
  expect(logs).toContain("agent-gh: enabled immutable releases");
  expect(logs).toContain("agent-gh: collaborator johnreesbot (write)");
});

test("setupRepo migrates existing v1 repos (strips retired checks from rulesets and classic protection) and downgrades admin invites before accepting", async () => {
  const actions: string[] = [];
  const io: SetupRepoIo = {
    env: { GH_CONFIG_DIR: "/tmp/gh-john" },
    gh: async (args, opts) => {
      const isBot = opts?.env !== undefined && opts.env.GH_CONFIG_DIR === undefined;
      const key = args.join(" ");
      if (isBot && key === "api user --jq .login") return { code: 0, stdout: "johnreesbot\n", stderr: "" };
      if (isBot && key === "api --paginate --slurp user/repository_invitations") {
        return { code: 0, stdout: JSON.stringify([[{ id: 77, permissions: "admin", repository: { full_name: "johnrees/old" } }]]), stderr: "" };
      }
      if (isBot && key === "api -X PATCH user/repository_invitations/77") { actions.push("accept:77"); return { code: 0, stdout: "", stderr: "" }; }
      if (!isBot && key === "api user --jq .login") return { code: 0, stdout: "johnrees\n", stderr: "" };
      if (!isBot && key === "api repos/johnrees/old") return { code: 0, stdout: JSON.stringify({ permissions: { admin: true }, default_branch: "main" }), stderr: "" };
      if (!isBot && key === "api -X PATCH repos/johnrees/old --input -") return { code: 0, stdout: "{}", stderr: "" };
      if (!isBot && key === "api --paginate --slurp repos/johnrees/old/rulesets?includes_parents=false") {
        return {
          code: 0,
          stdout: JSON.stringify([[
            { id: 10, name: "agent-gh: default branch", target: "branch" },
            { id: 11, name: "agent-gh: release tags", target: "tag" },
            { id: 20, name: "old v1 only", target: "branch" },
            { id: 21, name: "ci + v1", target: "branch" },
          ]]),
          stderr: "",
        };
      }
      if (!isBot && key === "api repos/johnrees/old/rulesets/10") {
        return {
          code: 0,
          stdout: JSON.stringify({
            id: 10,
            name: "agent-gh: default branch",
            target: "branch",
            enforcement: "active",
            conditions: { ref_name: { include: ["refs/heads/release/*"], exclude: [] } },
            rules: [
              { type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }, { context: "agent-review" }] } },
              { type: "pull_request", parameters: { required_approving_review_count: 2, require_code_owner_review: true, require_last_push_approval: true, dismiss_stale_reviews_on_push: false, required_review_thread_resolution: false } },
            ],
          }),
          stderr: "",
        };
      }
      if (!isBot && key === "api repos/johnrees/old/rulesets/11") {
        return { code: 0, stdout: JSON.stringify({ id: 11, name: "agent-gh: release tags", target: "tag", enforcement: "active", rules: [{ type: "creation" }] }), stderr: "" };
      }
      if (!isBot && key === "api repos/johnrees/old/rulesets/20") {
        return { code: 0, stdout: JSON.stringify({ id: 20, name: "old v1 only", target: "branch", enforcement: "active", rules: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "agent-review" }, { context: "agent-hold" }] } }] }), stderr: "" };
      }
      if (!isBot && key === "api repos/johnrees/old/rulesets/21") {
        return { code: 0, stdout: JSON.stringify({ id: 21, name: "ci + v1", target: "branch", enforcement: "active", conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } }, rules: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "check" }, { context: "agent-threads" }] } }] }), stderr: "" };
      }
      if (!isBot && key === "api -X DELETE repos/johnrees/old/rulesets/20") { actions.push("delete-ruleset:20"); return { code: 0, stdout: "", stderr: "" }; }
      if (!isBot && key === "api -X PUT repos/johnrees/old/rulesets/10 --input -") { actions.push(`put-ruleset:10:${opts?.stdin}`); return { code: 0, stdout: "{}", stderr: "" }; }
      if (!isBot && key === "api -X PUT repos/johnrees/old/rulesets/11 --input -") { actions.push(`put-ruleset:11:${opts?.stdin}`); return { code: 0, stdout: "{}", stderr: "" }; }
      if (!isBot && key === "api -X PUT repos/johnrees/old/rulesets/21 --input -") { actions.push(`put-ruleset:21:${opts?.stdin}`); return { code: 0, stdout: "{}", stderr: "" }; }
      if (!isBot && key === "api --paginate --slurp repos/johnrees/old/branches?protected=true") {
        return { code: 0, stdout: JSON.stringify([[{ name: "main" }, { name: "release/v1" }]]), stderr: "" };
      }
      if (!isBot && key === "api repos/johnrees/old/branches/main/protection/required_status_checks") {
        return { code: 0, stdout: JSON.stringify({ strict: true, checks: [{ context: "CI", app_id: 15368 }, { context: "custom-any", app_id: null }, { context: "agent-review", app_id: null }] }), stderr: "" };
      }
      if (!isBot && key === "api repos/johnrees/old/branches/release%2Fv1/protection/required_status_checks") {
        return { code: 0, stdout: JSON.stringify({ strict: false, checks: [{ context: "agent-hold", app_id: null }] }), stderr: "" };
      }
      if (!isBot && key === "api -X PATCH repos/johnrees/old/branches/main/protection/required_status_checks --input -") {
        actions.push(`patch-classic:${opts?.stdin}`);
        return { code: 0, stdout: "{}", stderr: "" };
      }
      if (!isBot && key === "api -X DELETE repos/johnrees/old/branches/release%2Fv1/protection/required_status_checks") {
        actions.push("delete-classic:release/v1");
        return { code: 0, stdout: "", stderr: "" };
      }
      if (!isBot && key === "api -X PUT repos/johnrees/old/immutable-releases") return { code: 0, stdout: "", stderr: "" };
      if (!isBot && key === "api -X PUT repos/johnrees/old/collaborators/johnreesbot -f permission=push") return { code: 0, stdout: "", stderr: "" };
      if (!isBot && key === "api -X PATCH repos/johnrees/old/invitations/77 -f permissions=write") { actions.push("downgrade:77"); return { code: 0, stdout: "{}", stderr: "" }; }
      if (!isBot && key === "api repos/johnrees/old/collaborators/johnreesbot/permission") return { code: 0, stdout: JSON.stringify({ permission: "write", role_name: "write" }), stderr: "" };
      return { code: 1, stdout: "", stderr: `unexpected: ${key}` };
    },
    print: () => {},
  };

  expect(await setupRepo(io, { repo: "johnrees/old" })).toBe(0);
  expect(actions).toContain("delete-ruleset:20");
  const put10 = JSON.parse(actions.find((a) => a.startsWith("put-ruleset:10:"))?.slice("put-ruleset:10:".length) ?? "{}") as {
    conditions: { ref_name: { include: string[]; exclude: string[] } };
    rules: { type: string; parameters?: Record<string, unknown> }[];
  };
  // Preserves extra protected refs, admin-added CI check, CODEOWNERS, last-push approval; enforces ~DEFAULT_BRANCH, default 0 approvals, squash, stale dismissal, and strips v1 agent-review.
  expect(put10.conditions.ref_name).toEqual({ include: ["refs/heads/release/*", "~DEFAULT_BRANCH"], exclude: [] });
  expect(put10.rules.find((r) => r.type === "required_status_checks")?.parameters?.required_status_checks).toEqual([{ context: "ci" }]);
  expect(put10.rules.find((r) => r.type === "pull_request")?.parameters).toEqual({
    required_approving_review_count: 0,
    require_code_owner_review: true,
    require_last_push_approval: true,
    dismiss_stale_reviews_on_push: true,
    required_review_thread_resolution: true,
    allowed_merge_methods: ["squash"],
  });
  expect(actions.some((a) => a.startsWith("put-ruleset:21:") && a.includes('"context":"check"') && !a.includes("agent-threads"))).toBe(true);
  expect(actions).toContain('patch-classic:{"strict":true,"checks":[{"context":"CI","app_id":15368},{"context":"custom-any","app_id":-1}]}');
  expect(actions).toContain("delete-classic:release/v1");
  // Invite 77 had admin permissions — must be downgraded to write BEFORE bot accepts it.
  expect(actions.indexOf("downgrade:77")).toBeGreaterThan(-1);
  expect(actions.indexOf("accept:77")).toBeGreaterThan(actions.indexOf("downgrade:77"));
});

test("setupRepo rejects empty args, non-admin callers, duplicate rulesets, admin bots, and aborts before inviting on failure", async () => {
  const baseIo = (overrides: Partial<Record<string, () => { code: number; stdout: string; stderr: string }>> = {}): SetupRepoIo => ({
    env: {},
    gh: async (args) => {
      const key = args.join(" ");
      if (overrides[key]) return overrides[key]!();
      if (key === "api user --jq .login") return { code: 0, stdout: "johnrees\n", stderr: "" };
      if (key === "api repos/johnrees/widget") return { code: 0, stdout: JSON.stringify({ permissions: { admin: true }, default_branch: "main" }), stderr: "" };
      if (key === "api -X PATCH repos/johnrees/widget --input -") return { code: 0, stdout: "{}", stderr: "" };
      if (key === "api --paginate --slurp repos/johnrees/widget/rulesets?includes_parents=false") return { code: 0, stdout: "[]", stderr: "" };
      if (key === "api -X POST repos/johnrees/widget/rulesets --input -") return { code: 0, stdout: "{}", stderr: "" };
      if (key === "api --paginate --slurp repos/johnrees/widget/branches?protected=true") return { code: 0, stdout: "[]", stderr: "" };
      if (key === "api -X PUT repos/johnrees/widget/immutable-releases") return { code: 0, stdout: "", stderr: "" };
      if (key === "api -X PUT repos/johnrees/widget/collaborators/johnreesbot -f permission=push") return { code: 0, stdout: "", stderr: "" };
      if (key === "api --paginate --slurp repos/johnrees/widget/invitations") return { code: 0, stdout: "[]", stderr: "" };
      if (key === "api repos/johnrees/widget/collaborators/johnreesbot/permission") return { code: 0, stdout: JSON.stringify({ permission: "write", role_name: "write" }), stderr: "" };
      return { code: 1, stdout: "", stderr: `unexpected: ${key}` };
    },
    print: () => {},
  });

  await expect(setupRepo(baseIo(), { repo: "", bot: "johnreesbot" })).rejects.toThrow("invalid repo");
  await expect(setupRepo(baseIo(), { repo: "johnrees/widget", bot: "johnreesbot", approvals: 11 })).rejects.toThrow("--approvals");
  await expect(setupRepo(baseIo(), { repo: "johnrees/..", bot: "johnreesbot" })).rejects.toThrow("invalid repo");
  await expect(setupRepo(baseIo(), { repo: "johnrees/widget", bot: "" })).rejects.toThrow("invalid GitHub username");
  await expect(setupRepo(baseIo(), { repo: "johnrees/widget", bot: "johnrees" })).rejects.toThrow("must differ from admin");

  await expect(setupRepo(baseIo({
    "api repos/johnrees/widget": () => ({ code: 0, stdout: JSON.stringify({ permissions: { admin: false } }), stderr: "" }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("admin access required");

  await expect(setupRepo(baseIo({
    "api --paginate --slurp repos/johnrees/widget/rulesets?includes_parents=false": () => ({
      code: 0,
      stdout: JSON.stringify([[{ id: 1, name: "agent-gh: default branch", target: "branch" }, { id: 2, name: "agent-gh: default branch", target: "branch" }]]),
      stderr: "",
    }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("multiple rulesets");

  await expect(setupRepo(baseIo({
    "api --paginate --slurp repos/johnrees/widget/rulesets?includes_parents=false": () => ({
      code: 0,
      stdout: JSON.stringify([[{ id: 9, name: "agent-gh: default branch", target: "branch" }]]),
      stderr: "",
    }),
    "api repos/johnrees/widget/rulesets/9": () => ({
      code: 0,
      stdout: JSON.stringify({ id: 9, name: "agent-gh: default branch", target: "branch", bypass_actors: [{ actor_id: 42, actor_type: "Team", bypass_mode: "always" }] }),
      stderr: "",
    }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("Team:42");

  await expect(setupRepo(baseIo({
    "api --paginate --slurp repos/johnrees/widget/rulesets?includes_parents=false": () => ({
      code: 0,
      stdout: JSON.stringify([[{ id: 9, name: "agent-gh: default branch", target: "branch" }]]),
      stderr: "",
    }),
    "api repos/johnrees/widget/rulesets/9": () => ({
      code: 0,
      stdout: JSON.stringify({ id: 9, name: "agent-gh: default branch", target: "branch", conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: ["refs/heads/main"] } } }),
      stderr: "",
    }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("ref exclusions");

  await expect(setupRepo(baseIo({
    "api repos/johnrees/widget/collaborators/johnreesbot/permission": () => ({ code: 0, stdout: JSON.stringify({ permission: "admin", role_name: "admin" }), stderr: "" }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("expected write");

  let invited = false;
  await expect(setupRepo(baseIo({
    "api -X POST repos/johnrees/widget/rulesets --input -": () => ({ code: 1, stdout: "", stderr: "Upgrade to GitHub Pro" }),
    "api -X PUT repos/johnrees/widget/collaborators/johnreesbot -f permission=push": () => { invited = true; return { code: 0, stdout: "", stderr: "" }; },
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("Upgrade to GitHub Pro");
  expect(invited).toBe(false);
});
