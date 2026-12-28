import React, { useEffect, useState } from "react";
import { usePluginAction } from "@paperclipai/plugin-sdk/ui";

const button = {
  padding: "8px 14px",
  border: "1px solid currentColor",
  borderRadius: 7,
  cursor: "pointer",
};
export function SecretsPage() {
  const pending = usePluginAction("pending"),
    submit = usePluginAction("submit"),
    reject = usePluginAction("reject"),
    skills = usePluginAction("skills");
  const [rows, setRows] = useState(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  async function refresh() {
    try {
      setRows(await pending({}));
    } catch {
      setRows(null);
      setMessage(
        "Cannot load requests. Check the company and reviewer settings.",
      );
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  async function perform(action, args) {
    setBusy(true);
    try {
      const result = await action(args);
      setMessage(
        {
          saved: "Encrypted file saved. Tell the requesting agent to resume.",
          rejected: "Request rejected.",
          synced: "Skills synchronized. Assign them to agents in Paperclip.",
          failed: "No confirmed write. Check the workspace and request again.",
        }[result.status] || "Check the file before retrying.",
      );
    } catch {
      setMessage(
        "Could not confirm the outcome. Check the file before retrying.",
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <main style={{ maxWidth: 760, margin: "32px auto", padding: 20 }}>
      <h1 style={{ fontSize: 26, fontWeight: 650 }}>SOPS secret requests</h1>
      <p>
        Check the destination before entering values. Requests expire after 30
        minutes.
      </p>
      <div style={{ display: "flex", gap: 12, margin: "20px 0" }}>
        <button style={button} disabled={busy} onClick={refresh}>
          Refresh
        </button>
        <button
          style={button}
          disabled={busy}
          onClick={() => perform(skills, {})}
        >
          Sync agent skills
        </button>
      </div>
      <p role="status">{message}</p>
      {rows?.length === 0 && <p>No pending requests.</p>}
      {rows?.map((r) => (
        <form
          key={r.id}
          autoComplete="off"
          style={{
            border: "1px solid #8886",
            padding: 20,
            borderRadius: 12,
            marginTop: 16,
            overflowWrap: "anywhere",
          }}
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const values = r.fields.map(
              (_, i) => form.elements.namedItem("field" + i).value,
            );
            form.reset();
            void perform(submit, { id: r.id, values });
          }}
        >
          <h2 style={{ fontWeight: 650 }}>
            {r.tool === "sops_set" ? "Update" : "Create"} · {r.repo}
          </h2>
          <p>
            {r.branch || "Shared workspace"} · <code>{r.path}</code>
          </p>
          <small>
            Agent {r.agent} · Workspace {r.workspace} · Request {r.id}
          </small>
          {r.fields.map((key, i) => (
            <label key={key} style={{ display: "block", margin: "14px 0" }}>
              {r.section}.{key}
              <input
                required
                type="password"
                autoComplete="new-password"
                name={"field" + i}
                style={{
                  display: "block",
                  width: "100%",
                  border: "1px solid #8888",
                  background: "transparent",
                  padding: 9,
                  borderRadius: 6,
                }}
              />
            </label>
          ))}
          <div style={{ display: "flex", gap: 12 }}>
            <button
              style={{ ...button, background: "#16634b", color: "white" }}
              disabled={busy}
              type="submit"
            >
              Encrypt and save
            </button>
            <button
              style={button}
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.currentTarget.form.reset();
                void perform(reject, { id: r.id });
              }}
            >
              Reject
            </button>
          </div>
        </form>
      ))}
    </main>
  );
}
