const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { connectionStore, validate } = require("../electron/connections.cjs");
const scratch = () =>
  fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "voices-"));
// Stands in for the keychain: reversible, but never the plain text.
const vault = {
  available: () => true,
  encrypt: (s) => "enc:" + Buffer.from([...s].reverse().join("")).toString("base64"),
  decrypt: (s) => {
    if (!s.startsWith("enc:")) throw new Error("cannot decrypt");
    return [...Buffer.from(s.slice(4), "base64").toString()].reverse().join("");
  },
};
// A local server standing in for Odoo, Strapi and a plain API; it records what it was sent.
async function serve(routes) {
  const seen = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      seen.push({ url: request.url, headers: request.headers, body });
      const route = routes[`${request.method} ${request.url}`];
      if (!route) return response.writeHead(404).end();
      const [status, payload, headers = {}] = route(request, body);
      response
        .writeHead(status, { "Content-Type": "application/json", ...headers })
        .end(payload === undefined ? "" : JSON.stringify(payload));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
test("addresses and fields are checked and trimmed to what each service uses", () => {
  const odoo = validate({
    kind: "odoo",
    name: "",
    url: " https://acme.odoo.com/odoo/?debug=1#x ",
    database: "acme",
    username: "me@acme.com",
    header: "ignored",
  });
  assert.equal(odoo.url, "https://acme.odoo.com/odoo");
  assert.equal(odoo.name, "Odoo");
  assert.equal(odoo.header, undefined);
  assert.equal(validate({ kind: "other", url: "https://x.io" }).header, "Authorization");
  assert.throws(() => validate({ kind: "nope", url: "https://x.io" }), /Choose a service/);
  assert.throws(() => validate({ kind: "strapi", url: "ftp://x.io" }), /https/);
  assert.throws(() => validate({ kind: "strapi", url: "x.io" }), /full address/);
  assert.throws(
    () => validate({ kind: "strapi", url: "https://me:key@x.io" }),
    /not in the address/,
  );
  assert.throws(
    () => validate({ kind: "other", url: "https://x.io", header: "X Key\n" }),
    /line breaks|letters, digits/,
  );
});
test("keys are stored encrypted, never listed, and kept when an edit leaves them empty", async () => {
  const dir = scratch();
  try {
    const file = path.join(dir, "connections.json");
    const store = connectionStore({ file, vault });
    await assert.rejects(
      store.save({ kind: "strapi", name: "CMS", url: "https://cms.example.com" }),
      /Enter the API key/,
    );
    const [saved] = await store.save({
      kind: "strapi",
      name: "CMS",
      url: "https://cms.example.com",
      secret: "  s3cret-token  ",
    });
    assert.equal(saved.hasSecret, true);
    assert.equal("secret" in saved, false);
    const disk = fs.readFileSync(file, "utf8");
    assert.ok(!disk.includes("s3cret-token"));
    if (process.platform !== "win32")
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const [edited] = await store.save({
      id: saved.id,
      kind: "strapi",
      name: "Website CMS",
      url: "https://cms.example.com/",
      secret: "",
    });
    assert.equal(edited.name, "Website CMS");
    assert.equal(edited.createdAt, saved.createdAt);
    assert.equal(
      vault.decrypt(JSON.parse(fs.readFileSync(file, "utf8")).connections[0].secret),
      "s3cret-token",
    );
    await assert.rejects(
      store.save({ id: "missing", kind: "strapi", url: "https://x.io", secret: "k" }),
      /no longer exists/,
    );
    assert.deepEqual(await store.remove(saved.id), []);
    const locked = connectionStore({ file, vault: { ...vault, available: () => false } });
    await assert.rejects(
      locked.save({ kind: "other", url: "https://x.io", secret: "k" }),
      /can't encrypt/,
    );
    assert.deepEqual(await locked.list(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("Odoo 19 is checked with the JSON-2 API and older Odoo by signing in", async () => {
  const dir = scratch();
  const modern = await serve({
    "POST /json/2/res.users/context_get": (request) =>
      request.headers.authorization === "bearer good"
        ? [200, { lang: "en_US" }]
        : [401, { name: "werkzeug.exceptions.Unauthorized", message: "Invalid apikey" }],
  });
  const legacy = await serve({
    "POST /jsonrpc": (_request, body) => {
      const [db, login, key] = JSON.parse(body).params.args;
      return [200, { jsonrpc: "2.0", id: 1, result: db === "acme" && login === "me" && key === "good" ? 7 : false }];
    },
  });
  try {
    const store = connectionStore({ file: path.join(dir, "c.json"), vault });
    const add = async (url, secret, extra = {}) =>
      (await store.save({ kind: "odoo", url, secret, ...extra })).at(-1).id;
    const good = await add(modern.url, "good", { database: "acme" });
    const result = await store.test(good);
    assert.equal(result.ok, true);
    assert.match(result.message, /accepted the API key/);
    assert.match(result.message, /isn't encrypted \(http\)/);
    assert.equal(modern.seen[0].headers["x-odoo-database"], "acme");
    const bad = await store.test(await add(modern.url, "bad"));
    assert.equal(bad.ok, false);
    assert.match(bad.message, /refused the API key: Invalid apikey/);
    assert.match(
      (await store.test(await add(legacy.url, "good"))).message,
      /Add the database and username/,
    );
    assert.equal(
      (await store.test(await add(legacy.url, "good", { database: "acme", username: "me" }))).ok,
      true,
    );
    assert.equal(
      (await store.test(await add(legacy.url, "wrong", { database: "acme", username: "me" }))).ok,
      false,
    );
  } finally {
    await modern.close();
    await legacy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("Strapi tokens and other services are checked without following redirects", async () => {
  const dir = scratch();
  const target = await serve({ "GET /": () => [200, {}] });
  const server = await serve({
    "GET /api/upload/files": (request) =>
      request.headers.authorization === "Bearer full"
        ? [200, []]
        : request.headers.authorization === "Bearer limited"
          ? [403, {}]
          : [401, {}],
    "GET /v1": (request) => [request.headers["x-api-key"] === "abc" ? 200 : 401, {}],
    "GET /moved": () => [302, undefined, { Location: `${target.url}/` }],
  });
  try {
    const store = connectionStore({ file: path.join(dir, "c.json"), vault });
    const add = async (input) => (await store.save(input)).at(-1).id;
    const strapi = (secret) => add({ kind: "strapi", url: server.url, secret });
    assert.equal((await store.test(await strapi("full"))).ok, true);
    assert.equal((await store.test(await strapi("limited"))).ok, true);
    assert.match((await store.test(await strapi("wrong"))).message, /refused the API token/);
    const other = await add({ kind: "other", url: `${server.url}/v1`, header: "X-API-Key", secret: "abc" });
    assert.equal((await store.test(other)).ok, true);
    const bearer = await add({ kind: "other", url: `${server.url}/v1`, secret: "abc" });
    assert.match((await store.test(bearer)).message, /refused the key \(HTTP 401\)/);
    assert.equal(server.seen.at(-1).headers.authorization, "Bearer abc");
    const moved = await add({ kind: "other", url: `${server.url}/moved`, secret: "abc" });
    assert.match((await store.test(moved)).message, /Use that address instead/);
    assert.equal(target.seen.length, 0, "the key must not follow a redirect");
    const gone = await add({ kind: "other", url: "http://127.0.0.1:9", secret: "abc" });
    assert.match((await store.test(gone)).message, /Couldn't reach 127\.0\.0\.1:9/);
  } finally {
    await server.close();
    await target.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("a key that can't be decrypted asks to be entered again", async () => {
  const dir = scratch();
  try {
    const file = path.join(dir, "c.json");
    const [saved] = await connectionStore({ file, vault }).save({
      kind: "other",
      url: "https://x.io",
      secret: "k",
    });
    const other = connectionStore({ file, vault: { ...vault, decrypt: () => { throw new Error("no"); } } });
    const result = await other.test(saved.id);
    assert.equal(result.ok, false);
    assert.match(result.message, /enter the key again/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
