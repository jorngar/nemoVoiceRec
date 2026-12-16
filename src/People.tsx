import React, { useEffect, useState } from "react";
import { Copy, UserPlus } from "lucide-react";
import { account, type Person } from "./hosted";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Your own account on the web version: password and signing out.
export function AccountSettings({ person }: { person: Person }) {
  const [open, setOpen] = useState(false),
    [current, setCurrent] = useState(""),
    [next, setNext] = useState(""),
    [problem, setProblem] = useState(""),
    [done, setDone] = useState(false);
  return (
    <div className="setting-field">
      <label>Your account</label>
      <p>
        {person.name} · {person.email}
        {person.admin ? " · administrator" : ""}
      </p>
      <div className="account-actions">
        {!person.odoo && (
          <button className="secondary-button" onClick={() => setOpen(!open)}>
            Change password
          </button>
        )}
        <button
          className="secondary-button"
          onClick={async () => {
            const done = await account.signOut().catch(() => null);
            if (done?.next) location.assign(done.next);
            else location.reload();
          }}
        >
          Sign out
        </button>
      </div>
      {open && (
        <form
          className="connection-form"
          aria-label="Change password"
          onSubmit={async (e) => {
            e.preventDefault();
            setProblem("");
            try {
              await account.changePassword(current, next);
              setDone(true);
              setOpen(false);
              setCurrent("");
              setNext("");
            } catch (e) {
              setProblem(message(e));
            }
          }}
        >
          <label>
            Current password
            <input
              className="call-link"
              type="password"
              autoComplete="current-password"
              required
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
          <label>
            New password
            <input
              className="call-link"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </label>
          {problem && (
            <p className="server-problem" role="alert">
              {problem}
            </p>
          )}
          <div className="connection-actions">
            <button className="secondary-button">Save</button>
          </div>
        </form>
      )}
      {done && <p role="status">Password changed. Your other browsers were signed out.</p>}
    </div>
  );
}

// Who may use this server. Voices sends no email: the administrator passes the link on.
export function PeopleSettings({ person }: { person: Person }) {
  const [people, setPeople] = useState<Person[]>([]),
    [email, setEmail] = useState(""),
    [name, setName] = useState(""),
    [admin, setAdmin] = useState(false),
    [link, setLink] = useState<{ email: string; url: string } | null>(null),
    [copied, setCopied] = useState(false),
    [problem, setProblem] = useState("");
  const load = () => account.people().then(setPeople, (e) => setProblem(message(e)));
  useEffect(() => void load(), []);
  const show = (email: string, token: string) => {
    setCopied(false);
    setLink({ email, url: `${location.origin}${location.pathname}#link=${token}` });
  };
  const run = async (work: () => Promise<unknown>) => {
    setProblem("");
    try {
      await work();
      await load();
    } catch (e) {
      setProblem(message(e));
    }
  };
  return (
    <div className="setting-field people">
      <label>People</label>
      <p>
        {person.odoo
          ? "People sign in with their Odoo account, and each sees only their own recordings. Who may use Voices is set in Odoo."
          : "Only people listed here can sign in, and each sees only their own recordings. A new link replaces someone’s password, so make one only when they ask."}
      </p>
      <ul>
        {people.map((p) => (
          <li key={p.id}>
            <span>
              <b>{p.name}</b> {p.email}
              {p.admin ? " · administrator" : ""}
              {p.ready ? "" : " · hasn’t signed in yet"}
            </span>
            {!person.odoo && (
              <button
                className="text-button"
                onClick={() => run(async () => show(p.email, await account.newLink(p.id)))}
              >
                New link
              </button>
            )}
            {p.id !== person.id && (
              <button
                className="text-button"
                onClick={() => {
                  if (confirm(`Remove ${p.email}? All their recordings are deleted from the server. This can’t be undone.`))
                    void run(() => account.remove(p.id));
                }}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {link && (
        <div className="people-link" role="status">
          <p>
            Send this to {link.email}. It works once, for 7 days, and lets
            whoever opens it choose the password.
          </p>
          <code>{link.url}</code>
          <button
            className="text-button"
            onClick={async () => {
              await navigator.clipboard.writeText(link.url);
              setCopied(true);
            }}
          >
            <Copy size={13} /> {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      )}
      {person.odoo && problem && (
        <p className="server-problem" role="alert">
          {problem}
        </p>
      )}
      {!person.odoo && <form
        className="connection-form"
        aria-label="Add a person"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const added = await account.add({ email, name, admin });
            show(added.user.email, added.link);
            setEmail("");
            setName("");
            setAdmin(false);
          });
        }}
      >
        <div className="server-fields even">
          <label>
            Email
            <input
              className="call-link"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            Name
            <input
              className="call-link"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </div>
        <label className="people-admin">
          <input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
          Administrator: can add and remove people and install what the server needs
        </label>
        {problem && (
          <p className="server-problem" role="alert">
            {problem}
          </p>
        )}
        <div className="connection-actions">
          <button className="secondary-button">
            <UserPlus size={14} /> Add person
          </button>
        </div>
      </form>}
    </div>
  );
}
