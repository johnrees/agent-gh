import { expect, test } from "bun:test";
import { botGhEnv, RULESETS, setupRepo, type SetupRepoIo } from "../src/setup-repo.ts";

test("botGhEnv strips GH_CONFIG_DIR and token overrides only when GH_CONFIG_DIR is set", () => {
  expect(botGhEnv({ PATH: "/usr/bin" })).toBeUndefined();
  expect(botGhEnv({ PATH: "/usr/bin", GH_CONFIG_DIR: "/tmp/gh-john", GH_TOKEN: "secret", GITHUB_TOKEN: "secret2" })).toEqual({ PATH: "/usr/bin" });
});

test("setupRepo protects first, creates rulesets + immutable releases, then invites and auto-accepts bot", async () => {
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
      if (!isBot && args[0] === "api" && args[1] === "repos/johnrees/widget") return { code: 0, stdout: JSON.stringify({ permissions: { admin: true } }), stderr: "" };
      if (!isBot && args[3] === "repos/johnrees/widget/rulesets?includes_parents=false") return { code: 0, stdout: "[[]]", stderr: "" };
      if (!isBot && args[2] === "POST" && args[3] === "repos/johnrees/widget/rulesets") return { code: 0, stdout: "{}", stderr: "" };
      if (!isBot && args[2] === "PUT" && args[3] === "repos/johnrees/widget/immutable-releases") return { code: 0, stdout: "", stderr: "" };
      if (!isBot && args[2] === "PUT" && args[3] === "repos/johnrees/widget/collaborators/johnreesbot") return { code: 0, stdout: JSON.stringify({ id: 99 }), stderr: "" };
      if (!isBot && args[1] === "repos/johnrees/widget/collaborators/johnreesbot/permission") return { code: 0, stdout: JSON.stringify({ permission: "write", role_name: "write" }), stderr: "" };
      return { code: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
    },
    print: (l) => logs.push(l),
  };

  expect(await setupRepo(io)).toBe(0);
  const endpoints = calls.map((c) => c.args.join(" "));
  const firstRuleset = endpoints.findIndex((e) => e.includes("POST repos/johnrees/widget/rulesets"));
  const immutable = endpoints.findIndex((e) => e.includes("PUT repos/johnrees/widget/immutable-releases"));
  const invite = endpoints.findIndex((e) => e.includes("PUT repos/johnrees/widget/collaborators/johnreesbot"));
  const accept = endpoints.findIndex((e) => e.includes("PATCH user/repository_invitations/99"));
  expect(firstRuleset).toBeGreaterThan(-1);
  expect(immutable).toBeGreaterThan(firstRuleset);
  expect(invite).toBeGreaterThan(immutable);
  expect(accept).toBeGreaterThan(invite);

  const posted = calls.filter((c) => c.args[2] === "POST" && c.args[3] === "repos/johnrees/widget/rulesets").map((c) => JSON.parse(c.stdin ?? "{}"));
  expect(posted).toEqual([...RULESETS]);
  expect(logs).toContain('agent-gh: created ruleset "agent-gh: default branch"');
  expect(logs).toContain('agent-gh: created ruleset "agent-gh: release tags"');
  expect(logs).toContain("agent-gh: enabled immutable releases");
  expect(logs).toContain("agent-gh: collaborator johnreesbot (write)");
});

test("setupRepo updates existing rulesets idempotently, rejects duplicate names, and refuses non-admin or admin-bot states", async () => {
  const updated: string[] = [];
  const baseIo = (overrides: Partial<Record<string, () => { code: number; stdout: string; stderr: string }>> = {}): SetupRepoIo => ({
    env: {},
    gh: async (args) => {
      const key = args.join(" ");
      if (overrides[key]) return overrides[key]!();
      if (key === "api user --jq .login") return { code: 0, stdout: "johnrees\n", stderr: "" };
      if (key === "api repos/johnrees/widget") return { code: 0, stdout: JSON.stringify({ permissions: { admin: true } }), stderr: "" };
      if (key === "api --paginate --slurp repos/johnrees/widget/rulesets?includes_parents=false") {
        return { code: 0, stdout: JSON.stringify([[{ id: 10, name: "agent-gh: default branch", target: "branch" }], [{ id: 11, name: "agent-gh: release tags", target: "tag" }]]), stderr: "" };
      }
      if (args[2] === "PUT" && args[3]?.startsWith("repos/johnrees/widget/rulesets/")) { updated.push(args[3]); return { code: 0, stdout: "{}", stderr: "" }; }
      if (key === "api -X PUT repos/johnrees/widget/immutable-releases") return { code: 0, stdout: "", stderr: "" };
      if (key === "api -X PUT repos/johnrees/widget/collaborators/johnreesbot -f permission=push") return { code: 0, stdout: "", stderr: "" };
      if (key === "api --paginate --slurp repos/johnrees/widget/invitations") return { code: 0, stdout: "[]", stderr: "" };
      if (key === "api repos/johnrees/widget/collaborators/johnreesbot/permission") return { code: 0, stdout: JSON.stringify({ permission: "write", role_name: "write" }), stderr: "" };
      return { code: 1, stdout: "", stderr: `unexpected: ${key}` };
    },
    print: () => {},
  });

  // Idempotent update via PUT.
  expect(await setupRepo(baseIo(), { repo: "johnrees/widget", bot: "johnreesbot" })).toBe(0);
  expect(updated).toEqual(["repos/johnrees/widget/rulesets/10", "repos/johnrees/widget/rulesets/11"]);

  // Rejects non-admin caller before touching anything.
  await expect(setupRepo(baseIo({
    "api repos/johnrees/widget": () => ({ code: 0, stdout: JSON.stringify({ permissions: { admin: false } }), stderr: "" }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("admin access required");

  // Rejects same account as bot and admin.
  await expect(setupRepo(baseIo(), { repo: "johnrees/widget", bot: "johnrees" })).rejects.toThrow("must differ from admin");

  // Rejects path-traversal repo names.
  await expect(setupRepo(baseIo(), { repo: "johnrees/..", bot: "johnreesbot" })).rejects.toThrow("invalid repo");

  // Rejects duplicate rulesets with same name+target.
  await expect(setupRepo(baseIo({
    "api --paginate --slurp repos/johnrees/widget/rulesets?includes_parents=false": () => ({
      code: 0,
      stdout: JSON.stringify([[{ id: 1, name: "agent-gh: default branch", target: "branch" }, { id: 2, name: "agent-gh: default branch", target: "branch" }]]),
      stderr: "",
    }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("multiple rulesets");

  // Fails if bot ended up with admin access instead of write.
  await expect(setupRepo(baseIo({
    "api repos/johnrees/widget/collaborators/johnreesbot/permission": () => ({ code: 0, stdout: JSON.stringify({ permission: "admin", role_name: "admin" }), stderr: "" }),
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("expected write");

  // Never invites collaborator if ruleset creation fails.
  let invited = false;
  await expect(setupRepo(baseIo({
    "api --paginate --slurp repos/johnrees/widget/rulesets?includes_parents=false": () => ({ code: 0, stdout: "[]", stderr: "" }),
    "api -X POST repos/johnrees/widget/rulesets --input -": () => ({ code: 1, stdout: "", stderr: "Upgrade to GitHub Pro" }),
    "api -X PUT repos/johnrees/widget/collaborators/johnreesbot -f permission=push": () => { invited = true; return { code: 0, stdout: "", stderr: "" }; },
  }), { repo: "johnrees/widget", bot: "johnreesbot" })).rejects.toThrow("Upgrade to GitHub Pro");
  expect(invited).toBe(false);
});
