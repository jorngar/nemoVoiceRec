import React, { useEffect, useState } from "react";
import { AudioLines, LoaderCircle } from "lucide-react";
import App from "./App";
import { account, administer, SIGNED_OUT, type Person } from "./hosted";
import { api } from "./storage";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
// A one-time link carries its token after the #, which browsers never send to servers, so it
// stays out of every log on the way.
const linkToken = () => /^#link=([\w-]{20,100})$/.exec(location.hash)?.[1] || "";

function Frame({
  title,
  children,
  over,
}: {
  title: string;
  children: React.ReactNode;
  over?: boolean;
}) {
  return (
    <div className={`sign-in ${over ? "over" : ""}`}>
      <main>
        <div className="sign-in-brand">
          <AudioLines size={20} /> Voices
        </div>
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  );
}
function SignIn({
  onDone,
  again,
}: {
  onDone: (person: Person) => void;
  again?: Person;
}) {
  const [email, setEmail] = useState(again?.email || ""),
    [password, setPassword] = useState(""),
    [problem, setProblem] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Frame title={again ? "Sign in again." : "Welcome back."} over={!!again}>
      {again && (
        <p>
          You were signed out. A recording in progress keeps going and is sent
          once you’re back in.
        </p>
      )}
      <form
        className="sign-in-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setProblem("");
          try {
            onDone(await account.signIn(email, password));
          } catch (e) {
            setProblem(message(e));
            setPassword("");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Email
          <input
            className="call-link"
            type="email"
            autoComplete="username"
            required
            autoFocus={!again}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label>
          Password
          <input
            className="call-link"
            type="password"
            autoComplete="current-password"
            required
            autoFocus={!!again}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {problem && (
          <p className="server-problem" role="alert">
            {problem}
          </p>
        )}
        <button className="primary-button" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <p className="subtle-note">
        Accounts are by invitation. Forgot your password? Ask your
        administrator for a new link.
      </p>
    </Frame>
  );
}
function UseLink({ link, onDone }: { link: string; onDone: (person: Person) => void }) {
  const [owner, setOwner] = useState<{ email: string; name: string } | null>(null),
    [password, setPassword] = useState(""),
    [again, setAgain] = useState(""),
    [problem, setProblem] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    account.link(link).then(setOwner, (e) => setProblem(message(e)));
  }, [link]);
  return (
    <Frame title={owner ? `Hello, ${owner.name}.` : "Your link."}>
      {owner && (
        <form
          className="sign-in-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (password !== again)
              return setProblem("The two passwords aren’t the same.");
            setBusy(true);
            setProblem("");
            try {
              onDone(await account.useLink(link, password));
            } catch (e) {
              setProblem(message(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <p>Choose a password for {owner.email}. A few words together work well.</p>
          <input type="hidden" autoComplete="username" value={owner.email} readOnly />
          <label>
            New password
            <input
              className="call-link"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label>
            The same again
            <input
              className="call-link"
              type="password"
              autoComplete="new-password"
              required
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          </label>
          <button className="primary-button" disabled={busy}>
            {busy ? "Saving…" : "Save and sign in"}
          </button>
        </form>
      )}
      {problem && (
        <p className="server-problem" role="alert">
          {problem}
        </p>
      )}
      {!owner && problem && (
        <button
          className="text-button"
          onClick={() => {
            history.replaceState(null, "", location.pathname);
            location.reload();
          }}
        >
          Go to sign in
        </button>
      )}
    </Frame>
  );
}

// The web version's front door. Nothing of the app is drawn, and no recording is asked for,
// until someone has signed in.
export function Gate() {
  const [person, setPerson] = useState<Person | null | undefined>(undefined),
    [problem, setProblem] = useState(""),
    [expired, setExpired] = useState(false),
    [link] = useState(linkToken);
  const enter = (next: Person) => {
    if (next.admin) administer(api);
    setPerson(next);
  };
  useEffect(() => {
    account
      .me()
      .then((me) => (me ? enter(me) : setPerson(null)))
      .catch((e) => setProblem(message(e)));
    const out = () => setExpired(true);
    window.addEventListener(SIGNED_OUT, out);
    return () => window.removeEventListener(SIGNED_OUT, out);
  }, []);
  if (link)
    return (
      <UseLink
        link={link}
        onDone={() => {
          history.replaceState(null, "", location.pathname);
          location.reload();
        }}
      />
    );
  if (person === undefined)
    return (
      <Frame title={problem ? "Not right now." : "One moment…"}>
        {problem ? (
          <>
            <p role="alert">{problem}</p>
            <button className="secondary-button" onClick={() => location.reload()}>
              Try again
            </button>
          </>
        ) : (
          <LoaderCircle className="spin" size={18} />
        )}
      </Frame>
    );
  if (!person) return <SignIn onDone={enter} />;
  return (
    <>
      <App person={person} />
      {expired && (
        <SignIn
          again={person}
          onDone={(next) => {
            // Someone else: start afresh, with nothing of the last person left in the page.
            if (next.id !== person.id) location.reload();
            else setExpired(false);
          }}
        />
      )}
    </>
  );
}
