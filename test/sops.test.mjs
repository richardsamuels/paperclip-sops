import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  realpathSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { parse, stringify } from "yaml";
import { pluginManifestV1Schema } from "@paperclipai/shared";
import manifest from "../dist/manifest.js";
import { setup } from "../dist/handlers.js";
import { save, snapshot, inspect } from "../dist/sops.js";
const bin = execFileSync("which", ["sops"], { encoding: "utf8" }).trim();
const age = () =>
  execFileSync("age-keygen", [], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
const key = age(),
  recipient = key.match(/age1\w+/)[0];
const p = {
  repoUrl: "https://github.com/example/app",
  projectId: "project",
  path: "app.sops.yaml",
  section: "stringData",
  encryptedRegex: "^(data|stringData)$",
  fields: ["A", "B", "C"],
  template: { kind: "Secret", apiVersion: "v1", metadata: { name: "app" } },
  recipients: [recipient],
};
function fixture(t) {
  const root = realpathSync(mkdtempSync("/tmp/pc-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = root + "/" + p.path;
  return {
    root,
    file,
    read: () => readFileSync(file, "utf8"),
    decrypt: () =>
      parse(
        execFileSync(bin, ["decrypt", file], {
          env: { ...process.env, SOPS_AGE_KEY: key },
          encoding: "utf8",
        }),
      ),
  };
}
test("Paperclip accepts the manifest and three managed skills", () => {
  pluginManifestV1Schema.parse(manifest);
  assert.equal(manifest.skills.length, 3);
});
test("multiple values stay encrypted through create, add and replace", (t) => {
  const { root, file, read, decrypt } = fixture(t);
  save(bin, root, p, "new", ["A", "B"], ["first value", "second value"]);
  const before = read();
  assert.equal(inspect(bin, before, p), "encrypted");
  assert.doesNotMatch(before, /first value|second value/);
  assert.equal(parse(before).metadata.name, "app");
  const hash = snapshot(root, p).hash;
  save(
    bin,
    root,
    p,
    hash,
    ["A", "C"],
    ["true", "special ' : $ ( ) \n line"],
    key,
  );
  assert.deepEqual(decrypt().stringData, {
    A: "true",
    B: "second value",
    C: "special ' : $ ( ) \n line",
  });
  assert.equal(parse(before).stringData.B, parse(read()).stringData.B);
  assert.throws(() => save(bin, root, p, hash, ["B"], ["stale"], key));
  const next = read();
  for (const attempt of [
    () =>
      save(bin, root, p, snapshot(root, p).hash, ["A", "B"], ["one", ""], key),
    () => save(bin, root, p, snapshot(root, p).hash, ["A"], ["oops"], age()),
    () => save(bin, root, p, snapshot(root, p).hash, ["--age"], ["oops"], key),
  ])
    assert.throws(attempt);
  assert.equal(read(), next);
  const doc = parse(next);
  doc.sops.encrypted_regex = "^other$";
  writeFileSync(file, stringify(doc));
  assert.throws(() =>
    save(bin, root, p, snapshot(root, p).hash, ["A"], ["oops"], key),
  );
});
test("paths and recipients cannot be substituted", (t) => {
  const { root, file, read } = fixture(t);
  assert.throws(() => snapshot(root, { ...p, path: "../escape.sops.yaml" }));
  symlinkSync("/dev/null", file);
  assert.throws(() => snapshot(root, p));
  rmSync(file);
  save(bin, root, p, "new", ["A"], ["test"]);
  assert.throws(() =>
    inspect(bin, read(), { ...p, recipients: [age().match(/age1\w+/)[0]] }),
  );
});

function fakeHost(t) {
  const f = fixture(t),
    tools = {},
    actions = {};
  const config = {
    companyId: "company",
    reviewerId: "owner",
    binary: bin,
    targets: JSON.stringify([p]),
    ageKey: { type: "secret_ref", secretId: "bound" },
  };
  const workspace = {
    id: "workspace",
    companyId: "company",
    projectId: "project",
    path: f.root,
    repoUrl: p.repoUrl,
    branchName: "test",
  };
  const operator = {
    companyId: "company",
    actor: { type: "user", userId: "owner", companyId: "company" },
  };
  const run = {
    agentId: "agent",
    companyId: "company",
    projectId: "project",
    runId: "run",
  };
  const input = { workspaceId: "workspace", path: p.path, fields: ["A", "B"] };
  let resolutions = 0;
  setup({
    config: { get: async () => config },
    executionWorkspaces: { get: async () => workspace },
    tools: { register: (name, _, handler) => (tools[name] = handler) },
    actions: { register: (name, handler) => (actions[name] = handler) },
    secrets: {
      resolve: async (ref, scope) => {
        assert.equal(ref, config.ageKey);
        assert.deepEqual(scope, { companyId: "company", configPath: "ageKey" });
        resolutions++;
        return key;
      },
    },
  });
  const pending = () => actions.pending({}, operator);
  return {
    ...f,
    tools,
    actions,
    config,
    workspace,
    run,
    operator,
    input,
    pending,
    resolutions: () => resolutions,
  };
}
test("only the configured board user can submit all fields once", async (t) => {
  const h = fakeHost(t),
    { tools, run, input, operator, actions } = h;
  const result = await tools.sops_encrypt(input, run);
  assert.match(result.content, /^pending/);
  assert.deepEqual(await tools.sops_encrypt(input, run), result);
  const [{ id }] = await h.pending();
  const params = { id, values: ["private-test-one", "private-test-two"] };
  for (const actor of [
    { type: "agent", userId: "owner" },
    { type: "user", userId: "other" },
    { type: "user", userId: "owner", companyId: "foreign" },
  ]) {
    await assert.rejects(
      actions.submit(params, {
        companyId: "company",
        actor: { companyId: "company", ...actor },
      }),
    );
  }
  assert.deepEqual(await actions.submit(params, operator), { status: "saved" });
  await assert.rejects(actions.submit(params, operator));
  assert.match((await tools.sops_encrypt(input, run)).content, /^saved/);
  assert.equal(h.resolutions(), 0);
  const { fields, ...status } = input;
  assert.equal((await tools.sops_filestatus(status, run)).content, "encrypted");
  assert.equal(h.resolutions(), 0);
  await tools.sops_set(input, run);
  const [update] = await h.pending();
  assert.doesNotMatch(JSON.stringify(update), /private-test/);
  const approval = actions.submit(
    { id: update.id, values: ["changed", "new"] },
    operator,
  );
  const duplicate = actions.submit(
    { id: update.id, values: ["wrong", "wrong"] },
    operator,
  );
  await assert.rejects(duplicate);
  assert.deepEqual(await approval, { status: "saved" });
  assert.equal(h.resolutions(), 1);
  assert.deepEqual(h.decrypt().stringData, { A: "changed", B: "new" });
});
test("refuse flags, foreign projects, unexpected fields and stale requests", async (t) => {
  const h = fakeHost(t),
    { tools, actions, input, run, operator, workspace } = h;
  for (const changes of [
    { flags: ["--keyservice"] },
    { values: ["test"] },
    { fields: ["unknown"] },
    { fields: ["B", "B"] },
    { path: "elsewhere.sops.yaml" },
    { workspaceId: "wrong" },
  ]) {
    assert.ok((await tools.sops_encrypt({ ...input, ...changes }, run)).error);
  }
  assert.ok(
    (await tools.sops_encrypt(input, { ...run, projectId: "foreign" })).error,
  );
  assert.deepEqual(await h.pending(), []);
  await tools.sops_encrypt(input, run);
  const [{ id }] = await h.pending();
  workspace.branchName = "different";
  assert.equal(
    (await actions.submit({ id, values: ["test", "test"] }, operator)).status,
    "failed",
  );
  assert.equal(snapshot(h.root, p).hash, "new");
  assert.equal(h.resolutions(), 0);
});
test("a rejection never creates the file", async (t) => {
  const h = fakeHost(t);
  await h.tools.sops_encrypt(h.input, h.run);
  const [{ id }] = await h.pending();
  await h.actions.reject({ id }, h.operator);
  assert.match(
    (await h.tools.sops_encrypt(h.input, h.run)).content,
    /^rejected/,
  );
  assert.equal(snapshot(h.root, p).hash, "new");
});

test("SDK routes a two-field request to the authenticated operator", async (t) => {
  const { createTestHarness } = await import("@paperclipai/plugin-sdk");
  const { root, decrypt } = fixture(t);
  const config = {
    companyId: "company",
    reviewerId: "owner",
    binary: bin,
    targets: JSON.stringify([p]),
  };
  const h = createTestHarness({ manifest, config });
  h.seed({
    executionWorkspaces: [
      {
        id: "workspace",
        companyId: "company",
        projectId: "project",
        repoUrl: p.repoUrl,
        path: root,
        branchName: "feature",
      },
    ],
  });
  setup(h.ctx);
  const scope = {
    companyId: "company",
    projectId: "project",
    agentId: "requester",
  };
  const args = { workspaceId: "workspace", path: p.path, fields: ["C", "B"] };
  assert.match(
    (await h.executeTool("sops_encrypt", args, scope)).content,
    /^pending/,
  );
  const board = {
    companyId: "company",
    actor: { type: "user", userId: "owner", companyId: "company" },
  };
  const [request] = await h.performAction("pending", {}, board);
  assert.deepEqual(request.fields, ["C", "B"]);
  const values = ["sdk-value-c", "sdk-value-b"];
  const result = await h.performAction(
    "submit",
    { id: request.id, values },
    board,
  );
  assert.equal(result.status, "saved");
  assert.deepEqual(decrypt().stringData, { C: values[0], B: values[1] });
  assert.doesNotMatch(
    JSON.stringify([result, h.logs, h.activity]),
    /sdk-value/,
  );
});
