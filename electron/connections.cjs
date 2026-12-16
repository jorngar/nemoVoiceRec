// Services Voices can be connected to, such as Odoo or Strapi: an address plus a secret (an
// API key or token). Secrets are encrypted by the operating system before they are written
// (Electron safeStorage: the login keychain on macOS, DPAPI on Windows) and never go back to
// the window, which only learns that a key is saved. Nothing here sends anything anywhere
// except "Check", which makes one request to the address the user entered.
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const KINDS = { odoo: "Odoo", strapi: "Strapi", other: "Other service" };
const TIMEOUT = 15000;
function text(value, max, label, required = false) {
  const s = typeof value === "string" ? value.trim() : "";
  if (required && !s) throw new Error(`${label} is required.`);
  if (s.length > max) throw new Error(`${label} is too long.`);
  if (/[\u0000-\u001f\u007f]/.test(s))
    throw new Error(`${label} can't contain line breaks.`);
  return s;
}
// The service's base address: http(s) only, no credentials, query or trailing slash.
function cleanURL(value) {
  const raw = text(value, 500, "Address", true);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Enter the full address, starting with https://");
  }
  if (!["https:", "http:"].includes(url.protocol))
    throw new Error("The address must start with https:// or http://");
  if (url.username || url.password)
    throw new Error("Put the key in the API key field, not in the address.");
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}
// Checks what the window sent and keeps only the fields its kind of service uses.
function validate(input, existing) {
  if (!input || typeof input !== "object") throw new Error("Invalid connection");
  if (!(input.kind in KINDS)) throw new Error("Choose a service.");
  const now = new Date().toISOString();
  const connection = {
    id: existing?.id || crypto.randomUUID(),
    kind: input.kind,
    name: text(input.name, 80, "Name") || KINDS[input.kind],
    url: cleanURL(input.url),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  if (input.kind === "odoo") {
    connection.database = text(input.database, 120, "Database");
    connection.username = text(input.username, 200, "Username");
  }
  if (input.kind === "other") {
    const header = text(input.header, 64, "Header") || "Authorization";
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(header))
      throw new Error("A header name can only use letters, digits and dashes.");
    connection.header = header;
  }
  return connection;
}
const view = ({ secret, ...connection }) => ({
  ...connection,
  hasSecret: !!secret,
});
const pass = (message) => ({ ok: true, message });
const fail = (message) => ({ ok: false, message });
// One request, with a time limit. Redirects are not followed, so a key is never sent on to
// an address the user did not enter.
async function request(url, init, fetchImpl) {
  const host = new URL(url).host;
  let response;
  try {
    response = await fetchImpl(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (error) {
    if (error?.name === "TimeoutError")
      throw new Error(`No answer from ${host} within 15 seconds.`);
    const code = error?.cause?.code;
    throw new Error(`Couldn't reach ${host}${code ? ` (${code})` : ""}.`);
  }
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel();
    const to = response.headers.get("location");
    throw new Error(
      to
        ? `${host} sends visitors on to ${new URL(to, url).origin}. Use that address instead.`
        : `${host} answered with a redirect (HTTP ${response.status}).`,
    );
  }
  return response;
}
// The message in a JSON error body, if there is one.
async function reason(response) {
  try {
    const body = await response.json();
    const message =
      body?.error?.data?.message ||
      body?.error?.message ||
      body?.message ||
      (typeof body?.error === "string" ? body.error : "");
    return message ? `: ${String(message).slice(0, 200)}` : "";
  } catch {
    return "";
  }
}
// Odoo 19 and later: the JSON-2 API with the key as a bearer token. Older Odoo has no JSON-2
// API (404), so the key is checked by signing in through JSON-RPC, which needs the database
// and username.
async function checkOdoo(c, secret, fetchImpl) {
  const modern = await request(
    `${c.url}/json/2/res.users/context_get`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `bearer ${secret}`,
        ...(c.database ? { "X-Odoo-Database": c.database } : {}),
      },
      body: "{}",
    },
    fetchImpl,
  );
  if (modern.ok) {
    void modern.body?.cancel();
    return pass("Odoo accepted the API key.");
  }
  if (modern.status === 401 || modern.status === 403)
    return fail(`Odoo refused the API key${await reason(modern)}.`);
  if (modern.status !== 404)
    return fail(
      `Odoo answered with HTTP ${modern.status}${await reason(modern)}.`,
    );
  void modern.body?.cancel();
  if (!c.database || !c.username)
    return fail(
      "This looks like Odoo 18 or earlier (or not Odoo). Add the database and username so Voices can check the key.",
    );
  const legacy = await request(
    `${c.url}/jsonrpc`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "call",
        params: {
          service: "common",
          method: "authenticate",
          args: [c.database, c.username, secret, {}],
        },
        id: 1,
      }),
    },
    fetchImpl,
  );
  if (legacy.status === 404) return fail("No Odoo was found at this address.");
  if (!legacy.ok) return fail(`Odoo answered with HTTP ${legacy.status}.`);
  const body = await legacy.json().catch(() => null);
  if (Number.isInteger(body?.result) && body.result > 0)
    return pass("Odoo accepted the username and API key.");
  if (body?.error)
    return fail(
      `Odoo said: ${String(body.error.data?.message || body.error.message).slice(0, 200)}`,
    );
  return fail("Odoo refused the username or API key.");
}
// Strapi checks a token when a route is used. The media library's list exists in every
// Strapi 4 and 5: 401 means the token is wrong; 403 means it is valid but not allowed there.
async function checkStrapi(c, secret, fetchImpl) {
  const response = await request(
    `${c.url}/api/upload/files`,
    { headers: { Authorization: `Bearer ${secret}` } },
    fetchImpl,
  );
  void response.body?.cancel();
  if (response.status === 401) return fail("Strapi refused the API token.");
  if (response.ok || response.status === 403)
    return pass("Strapi accepted the API token.");
  if (response.status === 404)
    return fail(
      "No Strapi API was found at this address. Use the server's address, without /api or /admin.",
    );
  return fail(`Strapi answered with HTTP ${response.status}.`);
}
// Anything else: one GET to the address with the key in the chosen header. A plain key in
// an Authorization header is sent as a bearer token; one with a scheme ("Basic …") as it is.
async function checkOther(c, secret, fetchImpl) {
  const host = new URL(c.url).host;
  const value =
    c.header.toLowerCase() === "authorization" && !/\s/.test(secret)
      ? `Bearer ${secret}`
      : secret;
  const response = await request(
    c.url,
    { headers: { [c.header]: value } },
    fetchImpl,
  );
  void response.body?.cancel();
  if (response.status === 401 || response.status === 403)
    return fail(`${host} refused the key (HTTP ${response.status}).`);
  if (response.ok) return pass(`${host} answered (HTTP ${response.status}).`);
  return fail(`${host} answered with HTTP ${response.status}.`);
}
async function check(c, secret, fetchImpl) {
  let result;
  try {
    result = await { odoo: checkOdoo, strapi: checkStrapi, other: checkOther }[
      c.kind
    ](c, secret, fetchImpl);
  } catch (error) {
    result = fail(error.message);
  }
  if (new URL(c.url).protocol === "http:")
    result.message +=
      " This address isn't encrypted (http), so the key travels in plain text.";
  return result;
}
// `vault` encrypts and decrypts secrets: { available(), encrypt(text), decrypt(data) }.
function connectionStore({ file, vault, fetchImpl = (...a) => fetch(...a) }) {
  async function read() {
    let data;
    try {
      data = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw new Error("Voices couldn't read its saved connections.");
    }
    return Array.isArray(data?.connections) ? data.connections : [];
  }
  async function store(connections) {
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ version: 1, connections }), {
      mode: 0o600,
    });
    await fs.rename(temp, file);
    return connections.map(view);
  }
  // Changes are made one at a time so two quick saves cannot lose each other.
  let queue = Promise.resolve();
  const serial = (change) => {
    const run = queue.then(change);
    queue = run.catch(() => {});
    return run;
  };
  return {
    list: async () => (await read()).map(view),
    // An empty secret when editing keeps the saved one.
    save: (input) =>
      serial(async () => {
        const all = await read();
        const index = input?.id ? all.findIndex((c) => c.id === input.id) : -1;
        if (input?.id && index < 0)
          throw new Error("This connection no longer exists.");
        const existing = index >= 0 ? all[index] : null;
        const next = validate(input, existing);
        const secret = text(input.secret, 8192, "API key");
        if (secret) {
          if (!vault.available())
            throw new Error(
              "This computer can't encrypt secrets for Voices, so the key was not saved.",
            );
          next.secret = vault.encrypt(secret);
        } else if (existing?.secret) next.secret = existing.secret;
        else throw new Error("Enter the API key or token.");
        if (index >= 0) all[index] = next;
        else all.push(next);
        return store(all);
      }),
    remove: (id) =>
      serial(async () => store((await read()).filter((c) => c.id !== id))),
    // For features that use a connection, in the main process only: the connection and
    // its decrypted key.
    unlock: async (id) => {
      const c = (await read()).find((item) => item.id === id);
      if (!c) throw new Error("This connection no longer exists.");
      try {
        return { connection: view(c), secret: vault.decrypt(c.secret) };
      } catch {
        throw new Error(
          `Voices can't unlock the key for ${c.name}. Edit the connection in Settings and enter the key again.`,
        );
      }
    },
    test: async (id) => {
      const c = (await read()).find((item) => item.id === id);
      if (!c) throw new Error("This connection no longer exists.");
      let secret;
      try {
        secret = vault.decrypt(c.secret);
      } catch {
        return fail(
          "Voices can't unlock this key, which may have been saved by another copy of Voices. Edit the connection and enter the key again.",
        );
      }
      return check(c, secret, fetchImpl);
    },
  };
}
module.exports = {
  KINDS,
  connectionStore,
  validate,
  cleanURL,
  request,
  reason,
};
