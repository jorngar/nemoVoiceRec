import React, { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import type { Agent, Settings } from "./types";
import { api } from "./storage";

const readable = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /(Error invoking remote method '[^']+': )?(Error: )+/g,
    "",
  );
const label = (s: NonNullable<Settings["agentServer"]>) =>
  `${s.user ? `${s.user}@` : ""}${s.host}`;

// Where agents run: on this computer, or on a server reached over SSH with this computer's
// own SSH setup (keys, SSH agent, ~/.ssh/config). Without a key there, a password signs in
// once so Voices can add a key of its own; Voices never saves the password.
export function AgentServerSettings({
  settings,
  onSettings,
}: {
  settings: Settings | null;
  onSettings: (next: Settings) => void;
}) {
  const saved = settings?.agentServer;
  const voicesKey = settings?.voicesKey;
  const [mode, setMode] = useState<"computer" | "server">(
    settings?.agentRunsOn === "server" ? "server" : "computer",
  );
  const [method, setMethod] = useState<"key" | "password">(
    saved?.host ? "key" : "password",
  );
  const [host, setHost] = useState(saved ? label(saved) : "");
  const [user, setUser] = useState(saved?.user || "");
  const [port, setPort] = useState(saved?.port ? String(saved.port) : "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [added, setAdded] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (settings?.agentRunsOn === "server") setMode("server");
  }, [settings?.agentRunsOn]);
  useEffect(() => {
    if (saved?.host && !host) {
      setHost(label(saved));
      setUser(saved.user || "");
      setPort(saved.port ? String(saved.port) : "");
      setMethod("key");
    }
  }, [saved?.host]);
  const ssh = settings?.sshAvailable !== false;
  const found = (settings?.agents || []).filter((a) => a.server && a.path);
  const checked =
    settings?.agentRunsOn === "server" && !!settings.serverCheckedAt;
  const usingVoicesKey = !!voicesKey && saved?.identityFile === voicesKey.path;

  async function run(action: () => Promise<Settings | null | undefined>) {
    setProblem("");
    setAdded(false);
    try {
      const next = await action();
      if (next) onSettings(next);
      return true;
    } catch (e) {
      setProblem(readable(e));
      return false;
    }
  }
  async function choose(next: "computer" | "server") {
    setMode(next);
    await run(async () => {
      if (next === "computer") return api.setAgentServer!("computer");
      if (saved?.host)
        return api.setAgentServer!("server", {
          host: label(saved),
          port: saved.port ? String(saved.port) : "",
        });
    });
  }
  // The user part of "you@host" fills the user field, and back.
  function changeHost(value: string) {
    setHost(value);
    const at = value.lastIndexOf("@");
    if (at > 0) setUser(value.slice(0, at));
  }
  const hostOnly = host.slice(host.lastIndexOf("@") + 1).trim();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    if (method === "password") {
      const ok = await run(() =>
        api.setupServerWithPassword!({ host: hostOnly, user, port, password }),
      );
      setPassword("");
      if (ok) {
        setAdded(true);
        setMethod("key");
        setHost(user ? `${user}@${hostOnly}` : hostOnly);
      }
    } else
      await run(async () => {
        onSettings(await api.setAgentServer!("server", { host, port }));
        return api.checkAgentServer!();
      });
    setBusy(false);
  }
  async function copyKey() {
    if (!voicesKey) return;
    await navigator.clipboard.writeText(voicesKey.publicKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }
  return (
    <div className="setting-field">
      <label htmlFor="agent-place">Where agents run</label>
      <p>
        On this computer, or on a server you reach over SSH, such as a VPS
        where your agents are already set up.
      </p>
      <select
        id="agent-place"
        className="language-select"
        value={mode}
        onChange={(e) => void choose(e.target.value as "computer" | "server")}
      >
        <option value="computer">On this computer</option>
        <option value="server" disabled={!ssh}>
          On a server, over SSH
        </option>
      </select>
      {!ssh && (
        <p>
          This computer has no SSH client. On Windows, add “OpenSSH Client” in
          Settings → System → Optional features.
        </p>
      )}
      {mode === "server" && ssh && (
        <form
          className="connection-form server-form"
          aria-label="Agent server"
          onSubmit={submit}
        >
          <p>
            The transcript text is sent over SSH to this server, and the agent
            runs there with the same limits as here. The first connection
            remembers the server’s identity, and Voices won’t connect if it
            changes.
          </p>
          <div className="server-fields">
            <label>
              Server
              <input
                className="call-link"
                required
                maxLength={320}
                spellCheck={false}
                autoComplete="off"
                placeholder={
                  method === "password" ? "203.0.113.5" : "you@203.0.113.5 or my-vps"
                }
                value={method === "password" ? hostOnly : host}
                onChange={(e) => changeHost(e.target.value)}
              />
            </label>
            <label>
              Port
              <input
                className="call-link"
                inputMode="numeric"
                maxLength={5}
                placeholder="22"
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
          </div>
          <label className="server-method">
            Sign in with
            <select
              className="language-select"
              aria-label="Sign in with"
              value={method}
              onChange={(e) => {
                setMethod(e.target.value as "key" | "password");
                setProblem("");
              }}
            >
              <option value="password">A password</option>
              <option value="key">An SSH key</option>
            </select>
          </label>
          {method === "password" ? (
            <>
              <div className="server-fields even">
                <label>
                  User
                  <input
                    className="call-link"
                    required
                    maxLength={64}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="root"
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                  />
                </label>
                <label>
                  Password
                  <input
                    className="call-link"
                    type="password"
                    required
                    autoComplete="off"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setProblem("");
                    }}
                  />
                </label>
              </div>
              <p>
                Voices signs in with the password once, adds a key of its own to
                the server (in ~/.ssh/authorized_keys), and signs in with that
                key from then on. The password isn’t saved.
              </p>
            </>
          ) : (
            <>
              <div className="server-key">
                <KeyRound size={13} />
                <span>
                  {usingVoicesKey
                    ? "Key: Voices’ own key"
                    : saved?.identityFile ||
                      "Key: from your SSH agent and ~/.ssh/config"}
                </span>
                <button
                  type="button"
                  className="text-button"
                  disabled={!saved?.host}
                  onClick={() => void run(() => api.chooseServerKey!(false))}
                >
                  Choose key…
                </button>
                {saved?.identityFile && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void run(() => api.chooseServerKey!(true))}
                  >
                    Use SSH agent
                  </button>
                )}
              </div>
              {voicesKey ? (
                <div className="voices-key">
                  <div className="voices-key-head">
                    <span>Voices’ key</span>
                    <button type="button" className="text-button" onClick={() => void copyKey()}>
                      {copied ? "Copied" : "Copy"}
                    </button>
                    {!usingVoicesKey && saved?.host && (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => void run(() => api.createServerKey!())}
                      >
                        Use it
                      </button>
                    )}
                  </div>
                  <code>{voicesKey.publicKey}</code>
                  <p>
                    Add it to the server in your VPS dashboard (most have a place
                    for SSH keys), or sign in with a password once and Voices
                    adds it.
                  </p>
                </div>
              ) : (
                <div className="voices-key">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void run(() => api.createServerKey!())}
                  >
                    Create a key for Voices
                  </button>
                  <p>
                    No key yet? Voices can make one, to paste into your VPS
                    dashboard.
                  </p>
                </div>
              )}
            </>
          )}
          <div className="connection-actions">
            <button
              className="secondary-button"
              disabled={
                busy ||
                !hostOnly ||
                (method === "password" && (!user.trim() || !password))
              }
            >
              {busy
                ? method === "password"
                  ? "Signing in…"
                  : "Checking…"
                : method === "password"
                  ? "Sign in and add key"
                  : "Save and check"}
            </button>
          </div>
          {problem ? (
            <p className="server-problem" role="alert">
              {problem}
            </p>
          ) : (
            checked &&
            saved && (
              <p className="connection-check" role="status">
                {added ? "Voices’ key is on the server now; the password wasn’t saved. " : ""}
                Connected to {label(saved)}
                {saved.port ? `:${saved.port}` : ""}
                {settings?.serverSystem ? ` (${settings.serverSystem})` : ""}.{" "}
                {found.length
                  ? `Found ${found.map((a) => a.name).join(", ")}.`
                  : "No agents found there yet: enter where yours is under the agent below."}
              </p>
            )
          )}
        </form>
      )}
      {mode === "computer" && problem && (
        <p className="server-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

// Where the chosen agent is on the server, for when the check can't find it.
export function ServerAgentPath({
  agent,
  typed,
  onSettings,
}: {
  agent: Agent;
  typed?: string;
  onSettings: (next: Settings) => void;
}) {
  const [value, setValue] = useState(typed || "");
  const [problem, setProblem] = useState("");
  async function save() {
    if (value.trim() === (typed || "")) return;
    try {
      onSettings(await api.setServerAgentPath!(agent.id, value));
      setProblem("");
    } catch (e) {
      setProblem(readable(e));
    }
  }
  return (
    <div className="server-path">
      <label htmlFor="server-agent-path">
        Where {agent.name} is on the server
      </label>
      <input
        id="server-agent-path"
        className="call-link"
        spellCheck={false}
        autoComplete="off"
        maxLength={1000}
        placeholder={agent.path || "~/.local/bin/…"}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
        }}
      />
      <p>
        {typed
          ? "Voices uses this path."
          : agent.path
            ? "Found by the check. Enter a path to use another copy."
            : "Not found by the check. Enter its full path, such as ~/.local/bin/claude."}
      </p>
      {problem && (
        <p className="server-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
