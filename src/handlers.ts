import { randomUUID } from "node:crypto";
import type {
  PluginContext,
  ToolRunContext,
  EnvSecretRefBinding,
} from "@paperclipai/plugin-sdk";
import { tools } from "./manifest.js";
import {
  type Policy,
  checkFields,
  ensure,
  snapshot,
  save,
  inspect,
} from "./sops.js";

type Config = {
  companyId: string;
  reviewerId: string;
  binary: string;
  targets: string;
  ageKey?: EnvSecretRefBinding;
};
type Input = { workspaceId: string; path: string; fields?: string[] };
type Request = {
  id: string;
  tool: string;
  run: ToolRunContext;
  input: Input;
  pin: string;
  hash: string;
  expires: number;
  status: string;
  repo: string;
  branch: string | null;
};
const refused =
  "SOPS request refused. Check the configured target, workspace, recipients and file state.";
export function setup(ctx: PluginContext) {
  const requests = new Map<string, Request>();
  const config = async () => (await ctx.config.get()) as unknown as Config;
  function prune() {
    for (const [id, r] of requests)
      if (r.expires <= Date.now()) requests.delete(id);
  }
  async function resolve(run: ToolRunContext, input: Input) {
    const c = await config();
    ensure(
      c.companyId &&
        run.companyId === c.companyId &&
        run.projectId &&
        run.agentId,
    );
    const matches = (JSON.parse(c.targets) as Policy[]).filter(
      (p) => p.projectId === run.projectId && p.path === input.path,
    );
    ensure(matches.length === 1);
    const p = matches[0];
    const w = await ctx.executionWorkspaces.get(input.workspaceId, c.companyId);
    ensure(
      w &&
        w.id === input.workspaceId &&
        w.companyId === c.companyId &&
        w.projectId === run.projectId &&
        w.repoUrl &&
        w.repoUrl === p.repoUrl,
    );
    const root = w.path || w.cwd;
    ensure(root);
    const pin = JSON.stringify([
      p,
      root,
      w.branchName,
      c.binary,
      c.ageKey,
      c.reviewerId,
    ]);
    return { p, c, w, root, pin };
  }
  for (const t of tools)
    ctx.tools.register(t.name, t, async (raw, run) => {
      try {
        prune();
        const input = raw as Input;
        const status = t.name === "sops_filestatus";
        ensure(
          Object.keys(input).every((k) =>
            ["workspaceId", "path", ...(status ? [] : ["fields"])].includes(k),
          ),
        );
        const { c, p, w, root, pin } = await resolve(run, input);
        if (!status) {
          checkFields(p, input.fields!);
          for (const r of requests.values()) {
            if (
              r.run.agentId === run.agentId &&
              r.pin === pin &&
              r.tool === t.name &&
              r.input.workspaceId === input.workspaceId &&
              JSON.stringify(r.input.fields) === JSON.stringify(input.fields)
            ) {
              if (["saved", "rejected", "failed"].includes(r.status))
                requests.delete(r.id);
              return { content: r.status + " " + r.id };
            }
          }
        }
        const { source, hash } = snapshot(root, p);
        const state = inspect(c.binary, source, p);
        if (status) return { content: state };
        ensure(
          (t.name === "sops_encrypt") === (state === "missing") &&
            requests.size < 100,
        );
        const id = randomUUID();
        requests.set(id, {
          id,
          tool: t.name,
          input,
          run: { ...run, connection: undefined },
          hash,
          pin,
          repo: p.repoUrl,
          branch: w.branchName,
          status: "pending",
          expires: Date.now() + 30 * 60_000,
        });
        return { content: "pending " + id };
      } catch {
        return { error: refused };
      }
    });
  for (const op of ["pending", "submit", "reject", "skills"])
    ctx.actions.register(op, async (params, { actor, companyId }) => {
      try {
        const cfg = await config();
        ensure(
          actor.type === "user" &&
            actor.userId &&
            actor.userId === cfg.reviewerId &&
            companyId === cfg.companyId &&
            actor.companyId === companyId,
        );
        prune();
        if (op === "skills") {
          for (const t of tools)
            await ctx.skills.managed.reconcile(
              t.name.replace("_", "-"),
              companyId,
            );
          return { status: "synced" };
        }
        if (op === "pending")
          return [...requests.values()]
            .filter((r) => r.status === "pending")
            .map((r) => ({
              id: r.id,
              tool: r.tool,
              repo: r.repo,
              branch: r.branch,
              agent: r.run.agentId,
              workspace: r.input.workspaceId,
              path: r.input.path,
              fields: r.input.fields,
              section: JSON.parse(r.pin)[0].section,
            }));
        const r = requests.get(String(params.id));
        ensure(r?.status === "pending");
        if (op === "reject") {
          r.status = "rejected";
          return { status: r.status };
        }
        r.status = "saving";
        try {
          const { p, c, root, pin } = await resolve(r.run, r.input);
          ensure(pin === r.pin);
          let key: string | undefined;
          if (r.tool === "sops_set") {
            ensure(c.ageKey?.type === "secret_ref");
            key =
              (await ctx.secrets.resolve(c.ageKey, {
                companyId,
                configPath: "ageKey",
              })) ?? undefined;
          }
          save(
            c.binary,
            root,
            p,
            r.hash,
            r.input.fields!,
            params.values as string[],
            key,
          );
          r.status = "saved";
        } catch {
          r.status = "failed";
        }
        return { status: r.status };
      } catch {
        throw Error(refused);
      }
    });
}
