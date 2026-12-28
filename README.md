# Paperclip SOPS

An agent requests field names. A designated Paperclip user enters the values on
the **SOPS** page and approves the whole batch. The worker writes encrypted
YAML in the selected execution workspace. The agent can then review and commit
the change.

## Install

1. Use Node 22 or newer, Paperclip 2026.1221.0 and SOPS 3.13.3. Install the
   SOPS binary at an operator-controlled absolute path on the plugin host.
   The worker must have local access to the execution workspace.
2. Run `npm ci` and `npm run build`. Install this directory as a local
   Paperclip plugin. For a packaged install, run `npm pack`.
3. To update existing files, create a dedicated age identity and add its
   **public recipient** to the approved SOPS rules. An existing key holder
   must run `sops updatekeys` on those files. Bind the private identity as a
   company secret to the plugin's **SOPS age identity** field. Leave agents
   unbound. Creating a new file and checking its status use no private key.
4. Set the company ID, reviewer user ID, SOPS executable and approved targets
   in the plugin settings. Use the exact project ID and repository URL from
   Paperclip. Paste a JSON array into **Approved targets**. Replace the sample
   recipients with every approved public recipient, including recovery keys.
5. Enable the plugin's connector for the intended agents. Open the SOPS page,
   click **Sync agent skills**, then assign the three managed skills in Paperclip.

## Example target

```json
[
  {
    "projectId": "PROJECT_UUID",
    "repoUrl": "https://github.com/example/infra",
    "path": "clusters/east/apps/mail/mail.sops.yaml",
    "section": "stringData",
    "encryptedRegex": "^(data|stringData)$",
    "fields": ["SMTP_USER", "SMTP_PASSWORD", "API_KEY"],
    "recipients": ["age1REPLACE_WITH_PUBLIC_RECIPIENT"],
    "template": {
      "apiVersion": "v1",
      "kind": "Secret",
      "metadata": { "name": "mail", "namespace": "default" },
      "type": "Opaque"
    }
  }
]
```

The public template supplies the metadata of a new file. Keep the encrypted
section out of it. Each target allows one top-level mapping of string values.
Omit `encryptedRegex` to encrypt just the named section. The example uses the
Kubernetes rule for both data sections. Existing files must match the configured
regex and age recipient set. Only single-document, age-only YAML is supported.
The operator controls the policy independently of changes in the checkout.

## Use

The `sops-encrypt` skill creates a missing file. The `sops-set` skill inserts
or updates fields in an existing file. Both tools accept the same arguments.

```json
{
  "workspaceId": "EXECUTION_WORKSPACE_UUID",
  "path": "clusters/east/apps/mail/mail.sops.yaml",
  "fields": ["SMTP_USER", "SMTP_PASSWORD"]
}
```

The `sops-filestatus` skill takes just the workspace ID and path. It checks
encryption metadata without verifying the MAC.

Open the company SOPS page, refresh, and check the branch, path, workspace,
request ID and fields. Enter up to 24 nonempty single-line strings and select
**Encrypt and save**, or reject the request. Tell the agent to resume.
Repeating the same request returns the pending or final status. Completed
results are consumed once. Requests expire after 30 minutes or a worker restart.

## Trust boundaries

The authenticated UI action sends values to the Paperclip server and plugin
worker. Use HTTPS and keep request-body tracing off. Values pass to SOPS via
stdin. Only updates resolve the age secret and supply it to SOPS in the child
environment. The plugin stages ciphertext privately and checks the workspace,
policy and original file digest before publishing the complete file. It never
commits or deploys. Failed commands return a generic message.

Paperclip bindings control API access. A process with the same OS identity,
a compromised plugin host, or an agent able to modify the plugin or SOPS
binary can still access sensitive material. Use trusted workspaces and avoid
concurrent checkout changes during approval. The final file check and rename
are separate operations. Review all workload changes before deployment.

## Test

Install `age-keygen` and `sops` on PATH and run `npm test`. The suite creates
temporary identities, exercises real SOPS commands and checks the Paperclip SDK
action and tool boundary.
