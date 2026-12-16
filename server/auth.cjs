// Who may use the web version. There is no public sign-up: an administrator adds people, and
// each gets a one-time link to choose their own password (the same kind of link resets a
// forgotten one). Passwords are kept as scrypt hashes; sessions and links only as SHA-256
// hashes of random tokens, so the files alone let nobody in.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeJSONSync, Problem } = require("./files.cjs");

const DAY = 24 * 3600 * 1000;
const SESSION_IDLE = 30 * DAY; // signed out after a month away
const SESSION_MAX = 180 * DAY; // and after six months in any case
const LINK_LIFE = 7 * DAY;
const MIN_PASSWORD = 12;
// OWASP's scrypt recommendation for 64 MB: N=2^16, r=8, p=2.
const COST = { N: 65536, r: 8, p: 2 };

const token = () => crypto.randomBytes(32).toString("base64url");
const digest = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const cleanEmail = (value) => String(value || "").trim().toLowerCase().slice(0, 254);

function createAuth({ directory, now = Date.now, cost = COST }) {
  const file = path.join(directory, "accounts.json");
  let data = { users: [], links: [], sessions: {} },
    stamp = "";
  // The command line (server/cli.cjs) edits the same file while the server runs, so it is
  // read again whenever it changed.
  const signature = () => {
    try {
      const s = fs.statSync(file);
      return `${s.ino}-${s.mtimeMs}-${s.size}`;
    } catch {
      return "";
    }
  };
  const load = () => {
    const current = signature();
    if (current !== stamp) {
      data = current
        ? JSON.parse(fs.readFileSync(file, "utf8"))
        : { users: [], links: [], sessions: {} };
      stamp = current;
    }
    return data;
  };
  const save = () => {
    const t = now();
    data.links = data.links.filter((l) => l.expiresAt > t);
    for (const [key, s] of Object.entries(data.sessions))
      if (t - s.seenAt > SESSION_IDLE || t - s.createdAt > SESSION_MAX)
        delete data.sessions[key];
    writeJSONSync(file, data);
    stamp = signature();
  };
  const find = (id) => {
    const user = load().users.find((u) => u.id === id);
    if (!user) throw new Problem(404, "That person no longer has an account.");
    return user;
  };
  const shown = (u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    admin: !!u.admin,
    ready: !!u.password || !!u.odooId,
    ...(u.odooId ? { odoo: true } : {}),
    createdAt: u.createdAt,
  });

  // scrypt is slow on purpose (64 MB each): two at a time, and a short queue, so a flood of
  // sign-ins can't exhaust a small server.
  let hashing = 0;
  const waiting = [];
  async function scrypt(password, salt, options) {
    if (hashing >= 2) {
      if (waiting.length >= 20)
        throw new Problem(503, "Too many people are signing in. Try again in a moment.");
      await new Promise((resolve) => waiting.push(resolve));
    }
    hashing++;
    try {
      return await new Promise((resolve, reject) =>
        crypto.scrypt(
          password.normalize("NFKC"),
          salt,
          32,
          { ...options, maxmem: 256 * options.N * options.r },
          (error, key) => (error ? reject(error) : resolve(key)),
        ),
      );
    } finally {
      hashing--;
      waiting.shift()?.();
    }
  }
  async function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const key = await scrypt(password, salt, cost);
    return { salt: salt.toString("base64"), key: key.toString("base64"), ...cost };
  }
  // Takes as long for an unknown address as for a known one.
  const nobody = { salt: Buffer.alloc(16).toString("base64"), key: Buffer.alloc(32).toString("base64"), ...cost };
  async function matches(password, saved) {
    const { salt, key, N, r, p } = saved || nobody;
    const given = await scrypt(String(password), Buffer.from(salt, "base64"), { N, r, p });
    return crypto.timingSafeEqual(given, Buffer.from(key, "base64")) && !!saved;
  }
  function checkPassword(password, user) {
    const text = String(password || "");
    if (text.length < MIN_PASSWORD)
      throw new Problem(400, `Use at least ${MIN_PASSWORD} characters. A few words together work well.`);
    if (text.length > 200) throw new Problem(400, "Use at most 200 characters.");
    const plain = text.toLowerCase();
    if (new Set(plain).size < 5 || plain === user.email || plain === user.email.split("@")[0])
      throw new Problem(400, "Choose a password that is harder to guess.");
    return text;
  }

  // Wrong passwords: a few free tries, then waits that double, up to 15 minutes. Counted
  // for the address from one place, for one place, and for the address from anywhere (with
  // far more free tries, so nobody can easily lock someone else out).
  const tries = new Map();
  const FREE = { pair: 5, place: 30, account: 100 };
  const keys = (email, place) => [
    ["pair", `${place} ${email}`],
    ["place", place],
    ["account", email],
  ];
  function waitFor(email, place) {
    let wait = 0;
    for (const [kind, key] of keys(email, place)) {
      const t = tries.get(`${kind}:${key}`);
      if (t) wait = Math.max(wait, t.until - now());
    }
    return wait;
  }
  function failed(email, place) {
    if (tries.size > 20000) tries.clear();
    for (const [kind, key] of keys(email, place)) {
      const id = `${kind}:${key}`,
        before = tries.get(id);
      const count = before && now() - before.last < 3600 * 1000 ? before.count + 1 : 1;
      const over = count - FREE[kind];
      tries.set(id, {
        count,
        last: now(),
        until: over < 0 ? 0 : now() + Math.min(15 * 60, 5 * 2 ** over) * 1000,
      });
    }
  }

  function createLink(userId) {
    find(userId);
    const value = token();
    data.links = data.links.filter((l) => l.userId !== userId);
    data.links.push({ hash: digest(value), userId, expiresAt: now() + LINK_LIFE });
    save();
    return value;
  }
  function findLink(value) {
    const hash = digest(value);
    const link = load().links.find((l) => l.hash === hash && l.expiresAt > now());
    if (!link)
      throw new Problem(410, "This link was already used or has expired. Ask your administrator for a new one.");
    return find(link.userId);
  }
  const endSessions = (userId, except) => {
    for (const [key, s] of Object.entries(data.sessions))
      if (s.userId === userId && key !== except) delete data.sessions[key];
  };
  const admins = () => data.users.filter((u) => u.admin);

  return {
    MIN_PASSWORD,
    people: () => load().users.map(shown),
    // Returns the person and the link token with which they choose a password.
    add({ email, name, admin = false }) {
      const address = cleanEmail(email);
      if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(address))
        throw new Problem(400, "Enter an email address, such as ana@example.com.");
      if (load().users.some((u) => u.email === address))
        throw new Problem(409, `${address} already has an account.`);
      const user = {
        id: crypto.randomUUID(),
        email: address,
        name: String(name || "").replace(/\s+/g, " ").trim().slice(0, 80) || address.split("@")[0],
        admin: !!admin,
        password: null,
        createdAt: new Date(now()).toISOString(),
      };
      data.users.push(user);
      save();
      return { user: shown(user), link: createLink(user.id) };
    },
    // Someone Odoo vouches for. Known by their Odoo id, never by address, and kept up to date.
    enter({ id, email, name, admin }) {
      let user = load().users.find((u) => u.odooId === id);
      const current = {
        email: cleanEmail(email),
        name: String(name || "").replace(/\s+/g, " ").trim().slice(0, 80) || cleanEmail(email),
        admin: !!admin,
      };
      if (user && Object.keys(current).every((k) => user[k] === current[k])) return shown(user);
      if (!user) {
        user = { id: crypto.randomUUID(), odooId: id, password: null, createdAt: new Date(now()).toISOString() };
        data.users.push(user);
      }
      Object.assign(user, current);
      save();
      return shown(user);
    },
    createLink,
    remove(id, by) {
      const user = find(id);
      if (id === by) throw new Problem(400, "You can't remove your own account.");
      if (user.admin && admins().length === 1)
        throw new Problem(400, "This is the only administrator.");
      data.users = data.users.filter((u) => u.id !== id);
      data.links = data.links.filter((l) => l.userId !== id);
      endSessions(id);
      save();
      return shown(user);
    },
    linkOwner: (value) => shown(findLink(value)),
    async useLink(value, password) {
      const { id } = findLink(value);
      const saved = await hashPassword(checkPassword(password, findLink(value)));
      // Looked up again: it may have been used while the password was being hashed.
      if (findLink(value).id !== id) throw new Problem(410, "This link has expired.");
      const user = find(id);
      user.password = saved;
      data.links = data.links.filter((l) => l.userId !== id);
      endSessions(id);
      save();
      return shown(user);
    },
    async signIn(email, password, place = "") {
      const address = cleanEmail(email);
      const wait = waitFor(address, place);
      if (wait > 0)
        throw new Problem(429, `Too many tries. Wait ${wait > 90000 ? `${Math.ceil(wait / 60000)} minutes` : `${Math.ceil(wait / 1000)} seconds`} and try again.`);
      const user = load().users.find((u) => u.email === address);
      if (!(await matches(String(password || "").slice(0, 200), user?.password))) {
        failed(address, place);
        throw new Problem(401, "That email and password don't match an account.");
      }
      tries.delete(`pair:${place} ${address}`);
      return shown(find(user.id));
    },
    // `grant`: the Odoo sign-in it rests on, if any (sso.cjs).
    startSession(userId, grant) {
      find(userId);
      const value = token();
      data.sessions[digest(value)] = { userId, createdAt: now(), seenAt: now(), ...(grant ? { grant } : {}) };
      save();
      return value;
    },
    // The signed-in person, or null.
    session(value) {
      if (!value) return null;
      const s = load().sessions[digest(value)],
        t = now();
      if (!s || t - s.seenAt > SESSION_IDLE || t - s.createdAt > SESSION_MAX) return null;
      const user = data.users.find((u) => u.id === s.userId);
      if (!user) return null;
      if (t - s.seenAt > 3600 * 1000) {
        s.seenAt = t;
        save();
      }
      return shown(user);
    },
    grantOf: (value) => (value && load().sessions[digest(value)]?.grant) || null,
    endSession(value) {
      load();
      delete data.sessions[digest(value)];
      save();
    },
    // Signs every other browser out.
    async changePassword(id, current, next, sessionValue, place = "") {
      const { email } = find(id);
      await this.signIn(email, current, place).catch((error) => {
        throw error.status === 401 ? new Problem(400, "Your current password isn't right.") : error;
      });
      const saved = await hashPassword(checkPassword(next, find(id)));
      find(id).password = saved;
      endSessions(id, digest(sessionValue));
      save();
    },
  };
}
module.exports = { createAuth, LINK_LIFE, SESSION_MAX };
