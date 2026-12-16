const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createFetch, isPublic } = require("../server/outside.cjs");
const { createVault } = require("../server/vault.cjs");

test("only public addresses count as public", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001::1", "ff02::1", "not an address"])
    assert.equal(isPublic(a), false, a);
  for (const a of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e"]) assert.equal(isPublic(a), true, a);
});

test("the server's own network can't be reached, however the address is written", async () => {
  let hits = 0;
  const inside = http.createServer((_q, r) => (hits++, r.end("secret"))).listen(0);
  await new Promise((r) => inside.once("listening", r));
  const { port } = inside.address();
  // A public-looking name that leads inside.
  const lookup = (host, options, done) =>
    done(null, [{ address: host === "both.example" ? "8.8.8.8" : "127.0.0.1", family: 4 }, { address: "127.0.0.1", family: 4 }].slice(host === "both.example" ? 1 : 0));
  const get = createFetch({ lookup, allowPrivate: false });
  for (const host of ["127.0.0.1", "localhost", "127.1", "2130706433", "0x7f000001", "0177.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "0.0.0.0", "innocent.example"])
    await assert.rejects(get(`http://${host}:${port}/`), (e) => e.cause?.code === "PRIVATE_ADDRESS", host);
  assert.equal(hits, 0);
  const allowed = createFetch({ allowPrivate: true });
  const answer = await allowed(`http://127.0.0.1:${port}/`);
  assert.equal(await answer.text(), "secret");
  await assert.rejects(allowed(`http://127.0.0.1:${port}/`, { signal: AbortSignal.abort(new Error("stop")) }), /stop/);
  inside.close();
});

test("keys are encrypted for their owner only", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "voices-vault-"));
  const vault = createVault({ directory });
  const sealed = vault("ana").encrypt("odoo-key ✓");
  assert.ok(!Buffer.from(sealed, "base64").includes("odoo-key"));
  assert.notEqual(sealed, vault("ana").encrypt("odoo-key ✓"));
  assert.equal(createVault({ directory })("ana").decrypt(sealed), "odoo-key ✓");
  assert.throws(() => vault("ben").decrypt(sealed));
  const changed = Buffer.from(sealed, "base64");
  changed[changed.length - 1] ^= 1;
  assert.throws(() => vault("ana").decrypt(changed.toString("base64")));
  assert.equal(fs.statSync(path.join(directory, "secret.key")).mode & 0o777, 0o600);
});
