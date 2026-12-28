import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

const descriptions = {
  set: "Request one or more changes to an existing SOPS file.",
  encrypt: "Request a new SOPS file from an approved public template.",
  filestatus: "Check whether a configured file contains SOPS ciphertext.",
};
export const tools = Object.entries(descriptions).map(([op, description]) => ({
  name: "sops_" + op,
  displayName: "SOPS " + op,
  description: description + " Never send values or command lines.",
  parametersSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      workspaceId: {
        type: "string",
        description: "Paperclip execution workspace UUID",
      },
      path: {
        type: "string",
        description: "Repository-relative .sops.yaml path",
      },
      ...(op === "filestatus"
        ? {}
        : {
            fields: {
              type: "array",
              items: { type: "string" },
              uniqueItems: true,
              minItems: 1,
              maxItems: 24,
              description:
                "Keys in the configured encrypted section. Names only.",
            },
          }),
    },
    required:
      op === "filestatus"
        ? ["workspaceId", "path"]
        : ["workspaceId", "path", "fields"],
  },
}));
const manifest: PaperclipPluginManifestV1 = {
  id: "paperclip-sops",
  version: "0.1.0",
  apiVersion: 1,
  displayName: "SOPS",
  author: "Richard Samuels",
  description:
    "Request confidential fields and save encrypted YAML in a Paperclip workspace.",
  categories: ["automation"],
  capabilities: [
    "agent.tools.register",
    "execution.workspaces.read",
    "secrets.read-ref",
    "skills.managed",
    "ui.page.register",
    "ui.action.register",
  ],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  instanceConfigSchema: {
    type: "object",
    required: ["companyId", "reviewerId", "binary", "targets"],
    properties: {
      companyId: { type: "string", title: "Paperclip company ID" },
      reviewerId: {
        type: "string",
        title: "Board user ID allowed to submit secrets",
      },
      binary: {
        type: "string",
        title: "Absolute SOPS executable path",
        default: "/usr/local/bin/sops",
      },
      targets: {
        type: "string",
        title: "Approved targets (JSON array)",
        description: "See README for path, recipient and field policies.",
      },
      ageKey: {
        title: "SOPS age identity",
        format: "secret-ref",
        type: "string",
      },
    },
  },
  tools,
  skills: tools.map((t) => {
    const slug = t.name.replace("_", "-");
    return {
      skillKey: slug,
      displayName: t.displayName,
      slug,
      description: t.description,
      markdown: [
        "---",
        "name: " + slug,
        "description: " + t.description,
        "---",
        "",
        "# " + t.displayName,
        "",
        "Use " +
          t.name +
          " with the current task’s execution workspaceId and the repository-relative path. Never use a different task’s checkout. If the execution workspace is unknown, stop and ask for it.",
        t.name === "sops_filestatus"
          ? "Report missing or encrypted. This check cannot establish authenticity or successful decryption."
          : 'Provide fields as one list of key names, for example ["API_KEY", "PASSWORD"]. Never collect values through chat, tool arguments, logs or files. Ask the user to open the SOPS page in Paperclip, check the repository and fields, submit the form, then tell you to resume. Repeat the same call to check the outcome. If the request expired, ask before resubmitting. After saved, inspect the encrypted diff, run repository validation and prepare a PR. Never deploy directly.',
      ].join("\n"),
    };
  }),
  ui: {
    slots: [
      {
        type: "page",
        id: "sops",
        displayName: "SOPS",
        routePath: "sops",
        exportName: "SecretsPage",
      },
    ],
  },
};
export default manifest;
