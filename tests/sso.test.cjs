const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../server/app.cjs");
const { createAuth } = require("../server/auth.cjs");
const { createSso } = require("../server/sso.cjs");

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices-sso-"));
// Odoo as seen from here (the real one: addon dckv_voices).
function fakeOdoo() {
  const o = { codes: new Map(), grants: new Map(), down: false, asked: 0 };
  o.fetch = async (url, { body }) => {
    if (o.down) throw new Error("connect ECONNREFUSED");
    o.asked++;
    const { secret, code, verifier, grant } = JSON.parse(body).params;
    const reply = (value) => new Response(JSON.stringify(value));
    if (secret !== "shared") return reply({ error: { message: "403: Forbidden" } });
    const what = url.split("/").pop();
    if (what === "token") {
      const c = o.codes.get(code);
      o.codes.delete(code);
      const ok = c && crypto.createHash("sha256").update(verifier).digest("base64url") === c.challenge;
      if (!ok) return reply({ result: null });
      const id = o.grants.size + 1;
      o.grants.set(id, c.user);
      return reply({ result: { grant: id, user: c.user } });
    }
    if (what === "check") return reply({ result: o.grants.get(grant) || null });
    if (what === "apps") return reply({ result: [{ name: "CRM", path: "/odoo/crm" }] });
    if (what === "sign_out") return reply({ result: o.grants.delete(grant) });
  };
  return o;
}
async function start({ secret = "shared" } = {}) {
  const data = temp(),
    dist = temp(),
    odoo = fakeOdoo(),
    clock = { t: Date.now() };
  fs.writeFileSync(path.join(dist, "index.html"), "<title>Voices</title>");
  const auth = createAuth({ directory: data });
  const sso = createSso({ url: "https://odoo.example.com/", secret, fetchImpl: odoo.fetch, now: () => clock.t });
  const app = createApp({ data, dist, auth, sso });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const browser = () => {
    const jar = new Map();
    const b = {
      jar,
      async send(method, url, body) {
        const response = await fetch(base + url, {
          method,
          redirect: "manual",
          body: body && JSON.stringify(body),
          headers: {
            "X-Voices": "1",
            ...(body ? { "Content-Type": "application/json" } : {}),
            Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
          },
        });
        for (const set of response.headers.getSetCookie()) {
          for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(set.includes(flag));
          const [, name, value] = /^([^=]+)=([^;]*)/.exec(set);
          value ? jar.set(name, value) : jar.delete(name);
        }
        const text = await response.text();
        return { status: response.status, location: response.headers.get("location"), body: /^[{[n]/.test(text) ? JSON.parse(text) : text };
      },
      // To Odoo and back; returns the address Odoo would send the browser to.
      async leave(user, query = "") {
        const there = new URL((await b.send("GET", `/api/sso/start${query}`)).location);
        assert.equal(there.origin + there.pathname, "https://odoo.example.com/dckv_voices/authorize");
        const code = crypto.randomUUID();
        odoo.codes.set(code, { challenge: there.searchParams.get("challenge"), user });
        return `/api/sso/callback?code=${code}&state=${there.searchParams.get("state")}`;
      },
      signIn: async (user, query) => b.send("GET", await b.leave(user, query)),
    };
    return b;
  };
  return { auth, odoo, clock, data, browser, close: () => new Promise((r) => (app.close(r), app.closeAllConnections())) };
}
const ANA = { id: 7, name: "Ana Ruiz", email: "ana@example.com", admin: false };

test("Odoo signs someone in, and knows them by id from then on", async () => {
  const s = await start(),
    b = s.browser();
  assert.deepEqual((await b.send("GET", "/api/me")).body, { user: null, sso: { home: "https://odoo.example.com/dckv_voices/home" } });
  assert.equal((await b.signIn(ANA)).location, "/#sso=done");
  const { user } = (await b.send("GET", "/api/me")).body;
  assert.deepEqual([user.email, user.name, user.admin, user.odoo], [ANA.email, ANA.name, false, true]);
  assert.equal((await b.send("GET", "/api/recordings")).status, 200);
  assert.deepEqual((await b.send("GET", "/api/sso/apps")).body, [{ name: "CRM", url: "https://odoo.example.com/odoo/crm" }]);
  // A new address is the same person; the same address on another id is not.
  const again = s.browser();
  await again.signIn({ ...ANA, email: "ana.ruiz@example.com" });
  assert.equal((await again.send("GET", "/api/me")).body.user.id, user.id);
  const other = s.browser();
  await other.signIn({ ...ANA, id: 8, email: "ana.ruiz@example.com" });
  assert.notEqual((await other.send("GET", "/api/me")).body.user.id, user.id);
  await s.close();
});

test("a callback only works once, in the browser that started it", async () => {
  const s = await start(),
    ana = s.browser(),
    mallory = s.browser();
  const back = await mallory.leave({ ...ANA, id: 9 });
  assert.equal((await ana.send("GET", back)).location, "/#sso=failed", "nobody can be signed in as someone else");
  await ana.send("GET", "/api/sso/start");
  assert.equal((await ana.send("GET", back)).location, "/#sso=failed");
  assert.equal((await ana.send("GET", "/api/me")).body.user, null);
  const own = await ana.leave(ANA);
  assert.equal((await ana.send("GET", own)).location, "/#sso=done");
  assert.equal((await s.browser().send("GET", own)).location, "/#sso=failed");
  await s.close();
});

test("access ends, and rights change, when Odoo says so; an outage doesn't end it at once", async () => {
  const s = await start(),
    b = s.browser();
  await b.signIn(ANA);
  const grant = [...s.odoo.grants.keys()][0];
  const before = s.odoo.asked;
  for (let i = 0; i < 5; i++) await b.send("GET", "/api/recordings");
  assert.equal(s.odoo.asked, before, "not asked for every request");
  assert.equal((await b.send("GET", "/api/people")).status, 403);
  s.odoo.grants.set(grant, { ...ANA, admin: true });
  s.clock.t += 61e3;
  assert.equal((await b.send("GET", "/api/people")).status, 200);
  s.odoo.down = true;
  s.clock.t += 30 * 60e3;
  assert.equal((await b.send("GET", "/api/recordings")).status, 200);
  s.clock.t += 60 * 60e3;
  assert.equal((await b.send("GET", "/api/recordings")).status, 503, "no answer for too long, but not signed out");
  s.odoo.down = false;
  assert.equal((await b.send("GET", "/api/recordings")).status, 200);
  s.odoo.grants.delete(grant);
  s.clock.t += 61e3;
  assert.equal((await b.send("GET", "/api/recordings")).status, 401);
  await s.close();
});

test("signing out of Voices signs out of Odoo; passwords and links don't work beside it", async () => {
  const s = await start(),
    b = s.browser();
  await b.signIn({ ...ANA, admin: true });
  const { link } = s.auth.add({ email: "old@example.com", admin: true });
  for (const [url, body] of [
    ["/api/sign-in", { email: "old@example.com", password: "x" }],
    ["/api/link", { link }],
    ["/api/link/use", { link, password: "quiet river morning" }],
    ["/api/password", { current: "a", next: "quiet river morning" }],
    ["/api/people", { email: "new@example.com" }],
  ])
    assert.equal((await b.send("POST", url, body)).status, 403, url);
  // A session from before, when passwords were used, is over too.
  const old = s.browser();
  old.jar.set("__Host-voices", s.auth.startSession(s.auth.people().find((p) => p.email === "old@example.com").id));
  assert.equal((await old.send("GET", "/api/recordings")).status, 401);
  assert.deepEqual((await b.send("POST", "/api/sign-out", {})).body, { next: "https://odoo.example.com/dckv_voices/home" });
  assert.equal(s.odoo.grants.size, 0);
  assert.equal((await b.send("GET", "/api/me")).body.user, null);
  await s.close();
});

test("a wrong secret lets nobody in, and a new tab says to go back", async () => {
  const wrong = await start({ secret: "other" });
  assert.equal((await wrong.browser().signIn(ANA)).location, "/#sso=failed");
  await wrong.close();
  const s = await start();
  assert.equal((await s.browser().signIn(ANA, "?again")).location, "/signed-in");
  await s.close();
});
