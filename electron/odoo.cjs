// Odoo for the Speakers tab: looks up contacts by name, creates contacts and logs notes on
// them. Odoo 19 and later: the JSON-2 API with the key as a bearer token. Odoo 18 and
// earlier: JSON-RPC (execute_kw), signed in with the database, username and key.
// Notes are internal notes (subtype mail.mt_note), which Odoo does not email to anyone.
const { request, reason } = require("./connections.cjs");
const FIELDS = ["name", "email", "phone", "function", "commercial_company_name"];
const escapeHtml = (s) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
// Plain text to the HTML the chatter shows: paragraphs and line breaks, everything escaped.
function noteHtml(text) {
  return String(text)
    .trim()
    .split(/\n\s*\n/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}
// server_version_info[0] is 16, 17… or "saas~17" on Odoo Online.
const majorVersion = (info) => {
  const n = parseInt(
    String(info?.server_version_info?.[0] ?? "").replace(/^saas~/, ""),
    10,
  );
  return Number.isFinite(n) ? n : 0;
};
const fold = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
// Same name first, then names starting with it, then the rest.
function rank(name, contacts) {
  const wanted = fold(name);
  const score = (c) =>
    fold(c.name) === wanted ? 0 : fold(c.name).startsWith(wanted) ? 1 : 2;
  return contacts
    .map((c) => ({ ...c, same: score(c) === 0 }))
    .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}
const clean = (row) => ({
  id: row.id,
  name: String(row.name || ""),
  email: row.email || "",
  phone: row.phone || "",
  job: row.function || "",
  company: row.commercial_company_name || "",
});
function failure(status, why) {
  if (status === 401 || status === 403)
    return `Odoo refused the API key${why}. Check it in Settings → Connections.`;
  if (status === 422) return `Odoo rejected the request${why}.`;
  return `Odoo answered with HTTP ${status}${why}.`;
}
function odooClient(c, secret, fetchImpl = (...a) => fetch(...a)) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `bearer ${secret}`,
    ...(c.database ? { "X-Odoo-Database": c.database } : {}),
  };
  let session = null;
  async function json2(model, method, body) {
    const response = await request(
      `${c.url}/json/2/${model}/${method}`,
      { method: "POST", headers, body: JSON.stringify(body) },
      fetchImpl,
    );
    if (!response.ok)
      throw new Error(failure(response.status, await reason(response)));
    return response.json();
  }
  async function rpc(service, method, args) {
    const response = await request(
      `${c.url}/jsonrpc`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "call",
          params: { service, method, args },
          id: 1,
        }),
      },
      fetchImpl,
    );
    if (!response.ok)
      throw new Error(`Odoo answered with HTTP ${response.status}.`);
    const body = await response.json();
    if (body?.error)
      throw new Error(
        `Odoo said: ${String(body.error.data?.message || body.error.message).slice(0, 300)}`,
      );
    return body?.result;
  }
  // Odoo 19+ answers JSON-2; older versions have no such route (404) and use JSON-RPC.
  async function connect() {
    if (session) return session;
    const probe = await request(
      `${c.url}/json/2/res.users/context_get`,
      { method: "POST", headers, body: "{}" },
      fetchImpl,
    );
    if (probe.ok) {
      void probe.body?.cancel();
      return (session = { json2: true });
    }
    if (probe.status !== 404)
      throw new Error(failure(probe.status, await reason(probe)));
    void probe.body?.cancel();
    if (!c.database || !c.username)
      throw new Error(
        "This Odoo is version 18 or earlier, which needs the database and username: add them in Settings → Connections.",
      );
    const uid = await rpc("common", "authenticate", [
      c.database,
      c.username,
      secret,
      {},
    ]);
    if (!Number.isInteger(uid) || uid <= 0)
      throw new Error(
        "Odoo refused the username or API key. Check them in Settings → Connections.",
      );
    const version = majorVersion(await rpc("common", "version", []));
    return (session = { json2: false, uid, version });
  }
  const execute = (s, method, args, kwargs = {}) =>
    rpc("object", "execute_kw", [
      c.database,
      s.uid,
      secret,
      "res.partner",
      method,
      args,
      kwargs,
    ]);
  return {
    // People (not companies) whose name contains this one, the same name first.
    async find(name) {
      const s = await connect();
      const domain = [
        ["name", "ilike", name],
        ["is_company", "=", false],
      ];
      const options = { fields: FIELDS, limit: 8, order: "name" };
      const rows = s.json2
        ? await json2("res.partner", "search_read", { domain, ...options })
        : await execute(s, "search_read", [domain], options);
      return rank(name, (Array.isArray(rows) ? rows : []).map(clean));
    },
    async create(name) {
      const s = await connect();
      const created = s.json2
        ? await json2("res.partner", "create", { vals_list: [{ name }] })
        : await execute(s, "create", [{ name }]);
      const id = Array.isArray(created) ? created[0] : created;
      if (!Number.isInteger(id)) throw new Error("Odoo did not create the contact.");
      return id;
    },
    // Odoo 17+ escapes a text body unless body_is_html is set; Odoo 16 has no such flag
    // and treats the body as HTML.
    async note(id, text) {
      const s = await connect();
      const message = {
        body: noteHtml(text),
        message_type: "comment",
        subtype_xmlid: "mail.mt_note",
      };
      if (s.json2)
        await json2("res.partner", "message_post", {
          ids: [id],
          ...message,
          body_is_html: true,
        });
      else
        await execute(
          s,
          "message_post",
          [[id]],
          s.version >= 17 ? { ...message, body_is_html: true } : message,
        );
    },
  };
}
// Works on every version: Odoo 17+ redirects the old web client address to its new one.
const contactURL = (c, id) =>
  `${c.url}/web#id=${id}&model=res.partner&view_type=form`;
module.exports = { odooClient, noteHtml, contactURL, rank };
