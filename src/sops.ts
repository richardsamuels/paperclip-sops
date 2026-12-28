import { spawnSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import {
  readFileSync,
  realpathSync,
  lstatSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  mkdtempSync,
  rmSync,
  linkSync,
} from "node:fs";
import { isAbsolute, join, dirname } from "node:path";
import { parse } from "yaml";

export type Policy = {
  projectId: string;
  repoUrl: string;
  path: string;
  section: string;
  fields: string[];
  recipients: string[];
  template: Record<string, unknown>;
  encryptedRegex?: string;
};
export function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error("Request refused");
}
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const key = (s: unknown) =>
  typeof s === "string" &&
  /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(s) &&
  !Object.hasOwn(Object.prototype, s) &&
  s !== "sops";
export function snapshot(root: string, policy: Policy) {
  const parts = policy.path.split("/");
  ensure(
    isAbsolute(root) &&
      realpathSync(root) === root &&
      parts.every(key) &&
      policy.path.endsWith(".sops.yaml"),
  );
  const file = join(root, policy.path);
  ensure(realpathSync(dirname(file)) === dirname(file));
  let source: string | null = null;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    ensure(stat.isFile() && stat.nlink === 1 && stat.size <= 1024 * 1024);
    source = readFileSync(file, "utf8");
  }
  return { file, source, hash: source === null ? "new" : digest(source) };
}

function run(
  binary: string,
  dir: string,
  args: string[],
  input = "",
  ageKey?: string,
) {
  ensure(isAbsolute(binary));
  const proc = spawnSync(binary, args, {
    cwd: dir,
    input,
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      HOME: dir,
      PATH: "/usr/bin:/bin",
      ...(ageKey ? { SOPS_AGE_KEY: ageKey } : {}),
    },
  });
  ensure(proc.status === 0);
  return proc.stdout;
}
function checked(text: string, p: Policy) {
  const doc = parse(text, { maxAliasCount: 0, stringKeys: true });
  const meta = doc?.sops;
  ensure(
    meta &&
      Object.keys(meta).every((k) =>
        ["age", "lastmodified", "mac", "encrypted_regex", "version"].includes(
          k,
        ),
      ),
  );
  ensure(meta.encrypted_regex === (p.encryptedRegex ?? "^" + p.section + "$"));
  ensure(Array.isArray(meta.age) && meta.age.length === p.recipients.length);
  const actual = meta.age.map((item: { recipient: string }) => item.recipient);
  ensure(p.recipients.every((r) => actual.includes(r)));
  if (p.template?.kind === "Secret") {
    const metadata = p.template.metadata as Record<string, unknown>;
    ensure(
      doc.kind === "Secret" &&
        doc.apiVersion === "v1" &&
        doc.metadata?.name === metadata.name &&
        doc.metadata.namespace === metadata.namespace,
    );
  }
  const section = doc[p.section];
  ensure(section && typeof section === "object" && !Array.isArray(section));
  ensure(
    Object.values(section).every(
      (v) => typeof v === "string" && v.startsWith("ENC[AES256_GCM,"),
    ),
  );
  return doc;
}
export function inspect(binary: string, source: string | null, policy: Policy) {
  if (source === null) return "missing";
  checked(source, policy);
  const dir = mkdtempSync("/tmp/pc-sops-");
  try {
    writeFileSync(join(dir, "input.yaml"), source, { mode: 0o600 });
    ensure(
      JSON.parse(run(binary, dir, ["filestatus", "input.yaml"])).encrypted ===
        true,
    );
    return "encrypted";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export function checkFields(p: Policy, fields: string[]) {
  ensure(
    key(p.section) &&
      !p.section.includes(".") &&
      Array.isArray(fields) &&
      fields.length > 0 &&
      fields.length <= 24 &&
      new Set(fields).size === fields.length,
  );
  ensure(fields.every((f) => key(f) && p.fields.includes(f)));
  ensure(
    p.recipients.length > 0 &&
      p.recipients.every((r) => /^age1[a-z0-9]+$/.test(r)),
  );
  ensure(
    !p.encryptedRegex ||
      (p.encryptedRegex === "^(data|stringData)$" &&
        ["data", "stringData"].includes(p.section)),
  );
}
export function save(
  binary: string,
  root: string,
  p: Policy,
  hash: string,
  fields: string[],
  values: string[],
  ageKey?: string,
) {
  checkFields(p, fields);
  ensure(
    Array.isArray(values) &&
      values.length === fields.length &&
      values.every(
        (v) =>
          typeof v === "string" &&
          v.length > 0 &&
          Buffer.byteLength(v) <= 65536,
      ),
  );
  const { file, source, hash: current } = snapshot(root, p);
  ensure(hash === current);
  const dir = mkdtempSync("/tmp/pc-sops-");
  const stage = join(dir, "input.yaml");
  try {
    let output: string;
    if (source === null) {
      ensure(
        !Object.hasOwn(p.template, p.section) &&
          !Object.hasOwn(p.template, "sops"),
      );
      const payload = {
        ...p.template,
        [p.section]: Object.fromEntries(fields.map((f, i) => [f, values[i]])),
      };
      output = run(
        binary,
        dir,
        [
          "encrypt",
          "--filename-override",
          "input.json",
          "--age",
          p.recipients.join(","),
          "--encrypted-regex",
          p.encryptedRegex ?? "^" + p.section + "$",
          "--input-type",
          "json",
          "--output-type",
          "yaml",
        ],
        JSON.stringify(payload),
      );
    } else {
      checked(source, p);
      ensure(ageKey);
      writeFileSync(stage, source, { mode: 0o600 });
      for (const [i, f] of fields.entries()) {
        const path = '["' + p.section + '"]["' + f + '"]';
        run(
          binary,
          dir,
          ["set", "--value-stdin", "input.yaml", path],
          JSON.stringify(values[i]),
          ageKey,
        );
      }
      output = readFileSync(stage, "utf8");
    }
    const result = checked(output, p);
    ensure(fields.every((f) => Object.hasOwn(result[p.section], f)));
    // Publish one complete ciphertext file. A failed field leaves the original intact.
    ensure(snapshot(root, p).hash === hash);
    const tmp = join(dirname(file), ".pc-sops-" + randomUUID());
    writeFileSync(tmp, output, { mode: 0o600, flag: "wx" });
    try {
      if (source === null) linkSync(tmp, file);
      else renameSync(tmp, file);
    } finally {
      if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
