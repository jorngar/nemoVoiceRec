import React, { useEffect, useState } from "react";
import { KeyRound, Plus } from "lucide-react";
import type { Connection, ConnectionInput, ConnectionKind } from "./types";
import { api, HOSTED, PLACE } from "./storage";
// Kinds of tool Voices can be connected to, with where each one's key is made.
const KINDS: {
  id: ConnectionKind;
  name: string;
  key: string;
  address: string;
  help: string;
}[] = [
  {
    id: "odoo",
    name: "Odoo",
    key: "API key",
    address: "https://mycompany.odoo.com",
    help: "Make a key in Odoo under your profile (My Profile or Preferences) → Account Security → New API Key. The database and username are only needed for Odoo 18 and earlier.",
  },
  {
    id: "strapi",
    name: "Strapi",
    key: "API token",
    address: "https://cms.example.com",
    help: "Make a token in Strapi under Settings → API Tokens → Create new API Token. Use the server’s address, without /api or /admin.",
  },
  {
    id: "other",
    name: "Other service",
    key: "API key or token",
    address: "https://api.example.com",
    help: "The key is sent in the header you name. In Authorization, a plain key is sent as “Bearer <key>”; one that starts with a scheme (“Basic …”) is sent as it is.",
  },
];
const kindOf = (id: ConnectionKind) => KINDS.find((k) => k.id === id)!;
// Electron prefixes errors thrown in the main process; show only the message itself.
const readable = (error: unknown) =>
  String(error instanceof Error ? error.message : error).replace(
    /(Error invoking remote method '[^']+': )?(Error: )+/g,
    "",
  );
const blank = (kind: ConnectionKind = "odoo"): ConnectionInput => ({
  kind,
  name: "",
  url: "",
  database: "",
  username: "",
  header: "Authorization",
  secret: "",
});
// Addresses and API keys of tools such as Odoo or Strapi. Keys go to the main process once,
// when they are typed, and are encrypted there; this list only shows whether one is saved.
export function ConnectionsSettings() {
  const available = !!api.connections;
  const [items, setItems] = useState<Connection[]>([]),
    [form, setForm] = useState<ConnectionInput | null>(null),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [checks, setChecks] = useState<
      Record<string, { ok?: boolean; message: string }>
    >({});
  useEffect(() => {
    api
      .connections?.()
      .then(setItems)
      .catch((e) => setError(readable(e)));
  }, []);
  async function check(id: string) {
    setChecks((c) => ({ ...c, [id]: { message: "Checking…" } }));
    try {
      const result = await api.testConnection!(id);
      setChecks((c) => ({ ...c, [id]: result }));
    } catch (e) {
      setChecks((c) => ({ ...c, [id]: { ok: false, message: readable(e) } }));
    }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setError("");
    try {
      const next = await api.saveConnection!(form);
      const saved = form.id
        ? next.find((c) => c.id === form.id)
        : next.find((c) => !items.some((i) => i.id === c.id));
      setItems(next);
      setForm(null);
      if (saved) void check(saved.id);
    } catch (e) {
      setError(readable(e));
    } finally {
      setSaving(false);
    }
  }
  async function remove(connection: Connection) {
    if (
      !window.confirm(
        `Remove ${connection.name}? Its key is deleted from ${PLACE}.`,
      )
    )
      return;
    try {
      setItems(await api.removeConnection!(connection.id));
      setForm(null);
    } catch (e) {
      setError(readable(e));
    }
  }
  const edit = (connection: Connection) => {
    setError("");
    setForm({
      id: connection.id,
      kind: connection.kind,
      name: connection.name,
      url: connection.url,
      database: connection.database || "",
      username: connection.username || "",
      header: connection.header || "Authorization",
      secret: "",
    });
  };
  const set = (changes: Partial<ConnectionInput>) =>
    setForm((f) => (f ? { ...f, ...changes } : f));
  const kind = form && kindOf(form.kind);
  return (
    <div className="setting-field">
      <label>Connections</label>
      <p>
        Addresses and API keys of tools Voices can connect to, such as Odoo or
        Strapi.{" "}
        {available
          ? HOSTED
            ? "They are yours alone. Keys are encrypted on your Voices server and are never shown again after you save them."
            : "Keys are encrypted with this computer’s keychain and are never shown again after you save them."
          : "Available in the desktop app, which encrypts keys with your computer’s keychain."}
      </p>
      {items.length > 0 && (
        <ul className="connection-list">
          {items.map((c) => (
            <li key={c.id}>
              <div className="connection-main">
                <span className="connection-kind">{kindOf(c.kind)?.name}</span>
                <strong>{c.name}</strong>
                <span className="connection-url">
                  {c.url}
                  {c.kind === "odoo" && c.database ? ` · ${c.database}` : ""}
                </span>
                <span className="connection-key">
                  <KeyRound size={11} />
                  {c.hasSecret ? "Key saved" : "No key saved"}
                </span>
              </div>
              <div className="connection-buttons">
                <button
                  type="button"
                  className="text-button"
                  aria-label={`Check ${c.name}`}
                  onClick={() => check(c.id)}
                  disabled={checks[c.id]?.message === "Checking…"}
                >
                  Check
                </button>
                <button
                  type="button"
                  className="text-button"
                  aria-label={`Edit ${c.name}`}
                  onClick={() => edit(c)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="text-button"
                  aria-label={`Remove ${c.name}`}
                  onClick={() => remove(c)}
                >
                  Remove
                </button>
              </div>
              {checks[c.id] && (
                <p
                  role="status"
                  className={`connection-check${checks[c.id].ok === true ? " ok" : checks[c.id].ok === false ? " bad" : ""}`}
                >
                  {checks[c.id].message}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {form && kind ? (
        <form
          className="connection-form"
          aria-label={form.id ? "Edit connection" : "Add a connection"}
          onSubmit={save}
        >
          <label>
            Service
            <select
              className="language-select"
              value={form.kind}
              disabled={!!form.id}
              onChange={(e) =>
                set({
                  kind: e.target.value as ConnectionKind,
                  header: "Authorization",
                })
              }
            >
              {KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Name
            <input
              className="call-link"
              value={form.name}
              maxLength={80}
              placeholder={kind.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          <label>
            Address
            <input
              className="call-link"
              type="url"
              required
              maxLength={500}
              spellCheck={false}
              placeholder={kind.address}
              value={form.url}
              onChange={(e) => set({ url: e.target.value })}
            />
          </label>
          {form.kind === "odoo" && (
            <>
              <label>
                Database
                <input
                  className="call-link"
                  maxLength={120}
                  spellCheck={false}
                  placeholder="mycompany"
                  value={form.database || ""}
                  onChange={(e) => set({ database: e.target.value })}
                />
              </label>
              <label>
                Username
                <input
                  className="call-link"
                  maxLength={200}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="you@mycompany.com"
                  value={form.username || ""}
                  onChange={(e) => set({ username: e.target.value })}
                />
              </label>
            </>
          )}
          {form.kind === "other" && (
            <label>
              Header
              <input
                className="call-link"
                maxLength={64}
                spellCheck={false}
                value={form.header || ""}
                onChange={(e) => set({ header: e.target.value })}
              />
            </label>
          )}
          <label>
            {kind.key}
            <input
              className="call-link"
              type="password"
              required={!form.id}
              maxLength={8192}
              autoComplete="off"
              spellCheck={false}
              placeholder={form.id ? "Saved. Leave empty to keep it." : ""}
              value={form.secret || ""}
              onChange={(e) => set({ secret: e.target.value })}
            />
          </label>
          <p>{kind.help}</p>
          {/^http:\/\//i.test(form.url.trim()) && (
            <p className="connection-check bad">
              This address isn’t encrypted (http), so the key would travel in
              plain text. Use https:// unless the service is on your own
              computer or network.
            </p>
          )}
          <div className="connection-actions">
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setForm(null);
                setError("");
              }}
            >
              Cancel
            </button>
            <button className="secondary-button" disabled={saving}>
              {saving ? "Saving…" : form.id ? "Save changes" : "Save connection"}
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          className="secondary-button"
          disabled={!available}
          onClick={() => {
            setError("");
            setForm(blank());
          }}
        >
          <Plus size={13} /> Add a connection
        </button>
      )}
      {error && (
        <p role="alert" className="connection-check bad">
          {error}
        </p>
      )}
    </div>
  );
}
