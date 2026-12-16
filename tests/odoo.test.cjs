const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { odooClient, noteHtml, contactURL } = require("../electron/odoo.cjs");
// A local stand-in for Odoo. `version`: 19 answers JSON-2; 16-18 only JSON-RPC.
async function fakeOdoo(version) {
  const calls = [];
  const people = [
    { id: 3, name: "Ana Pereira", email: "ana@acme.com", phone: false, function: "Sales", commercial_company_name: "Acme" },
    { id: 5, name: "Ana", email: false, phone: "+1 555", function: false, commercial_company_name: false },
  ];
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (c) => (raw += c));
    request.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      const send = (status, data) =>
        response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      calls.push({ url: request.url, headers: request.headers, body });
      const json2 = /^\/json\/2\/([\w.]+)\/(\w+)$/.exec(request.url);
      if (json2) {
        if (version < 19) return send(404, { message: "Not Found" });
        if (request.headers.authorization !== "bearer KEY")
          return send(401, { name: "werkzeug.exceptions.Unauthorized", message: "Invalid apikey" });
        const [, model, method] = json2;
        if (method === "context_get") return send(200, { lang: "en_US" });
        if (model === "res.partner" && method === "search_read") return send(200, people);
        if (model === "res.partner" && method === "create") return send(200, [42]);
        if (model === "res.partner" && method === "message_post") return send(200, [900]);
        return send(404, { message: "no such method" });
      }
      if (request.url === "/jsonrpc" && version < 19) {
        const { service, method, args } = body.params;
        if (service === "common" && method === "authenticate")
          return send(200, { result: args[2] === "KEY" && args[1] === "me" ? 7 : false });
        if (service === "common" && method === "version")
          return send(200, { result: { server_version_info: [version, 0, 0, "final", 0, ""] } });
        if (service === "object" && method === "execute_kw") {
          const [, uid, key, model, name] = args;
          if (uid !== 7 || key !== "KEY") return send(200, { error: { message: "Access Denied", data: { message: "Access Denied" } } });
          if (model === "res.partner" && name === "search_read") return send(200, { result: people });
          if (model === "res.partner" && name === "create") return send(200, { result: 43 });
          if (model === "res.partner" && name === "message_post") return send(200, { result: 901 });
        }
      }
      send(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    calls,
    connection: { kind: "odoo", url: `http://127.0.0.1:${server.address().port}`, database: "acme", username: "me" },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
test("notes are escaped HTML with paragraphs and line breaks", () => {
  assert.equal(
    noteHtml("Hello <b>Ana</b> & co\nsecond line\n\nNew \"para\""),
    "<p>Hello &lt;b&gt;Ana&lt;/b&gt; &amp; co<br>second line</p><p>New &quot;para&quot;</p>",
  );
});
test("Odoo 19: contacts are found, created and noted through JSON-2 as internal notes", async () => {
  const odoo = await fakeOdoo(19);
  try {
    const client = odooClient(odoo.connection, "KEY");
    const found = await client.find("ana");
    assert.deepEqual(found.map((c) => [c.id, c.same]), [[5, true], [3, false]]);
    assert.deepEqual(found[1], { id: 3, name: "Ana Pereira", email: "ana@acme.com", phone: "", job: "Sales", company: "Acme", same: false });
    const search = odoo.calls.find((c) => c.url.endsWith("/search_read"));
    assert.deepEqual(search.body.domain, [["name", "ilike", "ana"], ["is_company", "=", false]]);
    assert.equal(search.headers["x-odoo-database"], "acme");
    assert.equal(await client.create("Ben Lee"), 42);
    assert.deepEqual(odoo.calls.at(-1).body, { vals_list: [{ name: "Ben Lee" }] });
    await client.note(42, "Met on <Friday>");
    assert.deepEqual(odoo.calls.at(-1).body, {
      ids: [42],
      body: "<p>Met on &lt;Friday&gt;</p>",
      message_type: "comment",
      subtype_xmlid: "mail.mt_note",
      body_is_html: true,
    });
    assert.equal(odoo.calls.filter((c) => c.url.endsWith("/context_get")).length, 1, "one version check per client");
    assert.equal(contactURL(odoo.connection, 42), `${odoo.connection.url}/web#id=42&model=res.partner&view_type=form`);
    await assert.rejects(odooClient(odoo.connection, "WRONG").find("ana"), /refused the API key: Invalid apikey/);
  } finally {
    await odoo.close();
  }
});
test("Odoo 17 and 16 go through JSON-RPC, and only 17+ is told the body is HTML", async () => {
  for (const version of [17, 16]) {
    const odoo = await fakeOdoo(version);
    try {
      const client = odooClient(odoo.connection, "KEY");
      assert.equal((await client.find("Ana"))[0].id, 5);
      assert.equal(await client.create("Ben"), 43);
      await client.note(43, "Hi");
      const [db, uid, key, model, method, args, kwargs] = odoo.calls.at(-1).body.params.args;
      assert.deepEqual([db, uid, key, model, method, args], ["acme", 7, "KEY", "res.partner", "message_post", [[43]]]);
      assert.equal(kwargs.subtype_xmlid, "mail.mt_note");
      assert.equal(kwargs.message_type, "comment");
      assert.equal(kwargs.body, "<p>Hi</p>");
      assert.equal(kwargs.body_is_html, version >= 17 ? true : undefined);
    } finally {
      await odoo.close();
    }
  }
});
test("older Odoo without a database and username, or with a wrong key, says what to fix", async () => {
  const odoo = await fakeOdoo(17);
  try {
    await assert.rejects(
      odooClient({ ...odoo.connection, username: "" }, "KEY").find("Ana"),
      /version 18 or earlier, which needs the database and username/,
    );
    await assert.rejects(odooClient(odoo.connection, "WRONG").find("Ana"), /refused the username or API key/);
  } finally {
    await odoo.close();
  }
});
