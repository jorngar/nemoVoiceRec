// The web version of Voices: serves the interface, signs people in, receives recordings as
// they happen and keeps each person's library apart. It speaks plain HTTP and expects HTTPS
// in front of it (deploy/Caddyfile); browsers only allow recording on HTTPS pages anyway.
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const { connectionStore } = require("../electron/connections.cjs");
const { LANGUAGES, validLanguage } = require("../electron/language.cjs");
const { odooSync } = require("../electron/odoosync.cjs");
const { createAuth, SESSION_MAX } = require("./auth.cjs");
const { createJobs } = require("./jobs.cjs");
const { createLibrary, cleanTitle } = require("./library.cjs");
const { createFetch } = require("./outside.cjs");
const { createVault } = require("./vault.cjs");
const { createWork } = require("./work.cjs");
const { Problem } = require("./files.cjs");

const COOKIE = "__Host-voices";
const SSO_COOKIE = "__Host-voices-sso"; // a sign-in with Odoo on its way
const MAX_PIECE = 16e6;
const MAX_IMPORT = 8e9;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".wasm": "application/wasm",
};
const HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Permissions-Policy": "microphone=(self), display-capture=(self), camera=(), geolocation=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

function createApp({
  data,
  dist,
  ffmpegPath = "ffmpeg",
  trustProxy = false,
  auth = createAuth({ directory: data }),
  jobs = createJobs(),
  work = createWork({ data }),
  fetchImpl = createFetch(),
  sso = null, // signing in with Odoo (sso.cjs) instead of passwords
}) {
  const vaultFor = createVault({ directory: data });
  const libraries = new Map();
  const libraryOf = (userId) => {
    if (!libraries.has(userId))
      libraries.set(userId, createLibrary({ directory: path.join(data, "people", userId), ffmpegPath }));
    return libraries.get(userId);
  };

  const json = (response, status, value, headers = {}) => {
    const body = JSON.stringify(value ?? null);
    response
      .writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
        ...headers,
      })
      .end(body);
  };
  const cookieOf = (request, name = COOKIE) =>
    (request.headers.cookie || "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${name}=`))
      ?.slice(name.length + 1) || "";
  const signedIn = (value) => ({
    "Set-Cookie": `${COOKIE}=${value}; Path=/; Max-Age=${SESSION_MAX / 1000}; HttpOnly; Secure; SameSite=Lax`,
  });
  const signedOut = { "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` };
  // Behind the proxy, the last address it added is the visitor's.
  const placeOf = (request) =>
    (trustProxy && String(request.headers["x-forwarded-for"] || "").split(",").pop().trim()) ||
    request.socket.remoteAddress ||
    "";

  async function body(request, limit) {
    if (Number(request.headers["content-length"]) > limit) throw new Problem(413, "That is too large.");
    const parts = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > limit) throw new Problem(413, "That is too large.");
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }
  async function fields(request, limit = 100e3) {
    if (!/^application\/json\b/.test(request.headers["content-type"] || ""))
      throw new Problem(415, "Expected JSON.");
    try {
      const value = JSON.parse((await body(request, limit)).toString("utf8"));
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch (error) {
      if (error instanceof Problem) throw error;
    }
    throw new Problem(400, "Expected JSON.");
  }
  // Another website can make a signed-in browser send requests here. The cookie isn't sent
  // along with most of those (SameSite), and none of them can add this header.
  function checkSameSite(request) {
    if (request.headers["x-voices"] !== "1") throw new Problem(403, "This request didn't come from Voices.");
    const origin = request.headers.origin;
    if (!origin) return;
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {}
    if (host !== request.headers.host) throw new Problem(403, "This request didn't come from Voices.");
  }

  // --- What each address does ---
  // Everyone: signing in and using a link. The rest needs a signed-in person, and some an
  // administrator. A handler gets { request, response, url, user, library, params }.
  const routes = [];
  const route = (method, pattern, access, handler) =>
    routes.push({
      method,
      access,
      handler,
      pattern: new RegExp(`^${pattern.replace(/:(\w+)/g, "(?<$1>[\\w-]{1,64})")}$`),
    });

  route("GET", "/api/health", "anyone", async () => ({ ok: true }));
  route("GET", "/api/me", "anyone", async ({ user }) => ({ user, ...(sso ? { sso: { home: sso.home } } : {}) }));

  // With Odoo, accounts and passwords are Odoo's business.
  const own = (method, pattern, access, handler) =>
    route(method, pattern, access, sso ? async () => { throw new Problem(403, "Accounts are managed in Odoo."); } : handler);
  if (sso) {
    const go = (response, address, cookies) =>
      response.writeHead(303, { Location: address, "Cache-Control": "no-store", "Set-Cookie": cookies }).end();
    const passing = (value, age) => `${SSO_COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
    // `again`: from a page that was signed out, in a new tab so that a recording goes on.
    route("GET", "/api/sso/start", "anyone", async ({ response, url }) => {
      const { state, verifier, address } = sso.begin();
      go(response, address, [passing([state, verifier, url.searchParams.has("again") ? "again" : "new"].join("."), 600)]);
    });
    route("GET", "/api/sso/callback", "anyone", async ({ request, response, url }) => {
      const [state, verifier, kind] = cookieOf(request, SSO_COOKIE).split(".");
      const code = url.searchParams.get("code");
      const answer =
        state && code && url.searchParams.get("state") === state
          ? await sso.redeem(code, verifier).catch(() => null)
          : null;
      if (!answer) return go(response, "/#sso=failed", [passing("", 0)]);
      const { id } = auth.enter(answer.user);
      auth.endSession(cookieOf(request));
      go(response, kind === "again" ? "/signed-in" : "/#sso=done", [
        passing("", 0),
        signedIn(auth.startSession(id, answer.grant))["Set-Cookie"],
      ]);
    });
    route("GET", "/api/sso/apps", "person", async ({ request }) => sso.apps(auth.grantOf(cookieOf(request))));
  }
  own("POST", "/api/sign-in", "anyone", async ({ request, response }) => {
    const { email, password } = await fields(request);
    const user = await auth.signIn(email, password, placeOf(request));
    json(response, 200, { user }, signedIn(auth.startSession(user.id)));
  });
  own("POST", "/api/link", "anyone", async ({ request }) => {
    const { email, name } = auth.linkOwner((await fields(request)).link);
    return { email, name };
  });
  own("POST", "/api/link/use", "anyone", async ({ request, response }) => {
    const { link, password } = await fields(request);
    const user = await auth.useLink(link, password);
    json(response, 200, { user }, signedIn(auth.startSession(user.id)));
  });
  route("POST", "/api/sign-out", "person", async ({ request, response }) => {
    const grant = auth.grantOf(cookieOf(request));
    auth.endSession(cookieOf(request));
    // Out of Odoo as well, or the next visit would sign them straight back in.
    if (sso && grant) await sso.signOut(grant).catch(() => {});
    json(response, 200, sso ? { next: sso.home } : {}, signedOut);
  });
  own("POST", "/api/password", "person", async ({ request, user }) => {
    const { current, next } = await fields(request);
    await auth.changePassword(user.id, current, next, cookieOf(request), placeOf(request));
    return {};
  });

  route("GET", "/api/people", "admin", async () => auth.people());
  own("POST", "/api/people", "admin", async ({ request }) => {
    const { email, name, admin } = await fields(request);
    return auth.add({ email, name, admin: admin === true });
  });
  own("POST", "/api/people/:id/link", "admin", async ({ params }) => ({ link: auth.createLink(params.id) }));
  // Removing someone deletes their recordings too.
  route("DELETE", "/api/people/:id", "admin", async ({ params, user }) => {
    auth.remove(params.id, user.id);
    jobs.cancelAll(params.id);
    libraries.delete(params.id);
    tools.delete(params.id);
    if (/^[0-9a-f-]{36}$/.test(params.id))
      await fsp.rm(path.join(data, "people", params.id), { recursive: true, force: true });
    return {};
  });

  const settingsFor = async (user, library) => ({
    enginePath: "",
    modelPath: "",
    ...(await library.settings()),
    ...(await work.agents(user.admin)),
  });
  route("GET", "/api/settings", "person", async ({ user, library }) => settingsFor(user, library));
  route("GET", "/api/languages", "person", async () => LANGUAGES);
  route("PATCH", "/api/settings", "person", async ({ request, user, library }) => {
    const { language, summaryLanguage, agent } = await fields(request);
    if (language !== undefined) {
      if (!validLanguage(language)) throw new Problem(400, "Unknown language.");
      await library.saveSettings({ language });
    }
    if (summaryLanguage !== undefined) {
      if (summaryLanguage !== "original" && !LANGUAGES.includes(summaryLanguage))
        throw new Problem(400, "Unknown language.");
      await library.saveSettings({ summaryLanguage });
    }
    if (agent !== undefined) {
      if (!user.admin) throw new Problem(403, "Only an administrator can change the agent.");
      await work.chooseAgent(agent);
    }
    return settingsFor(user, library);
  });
  route("GET", "/api/speech", "person", async () => work.speech.check());
  route("POST", "/api/speech", "admin", async () => {
    work.speech.install().catch((error) => console.error("Installing transcription:", error.message));
    return work.speech.state();
  });
  route("DELETE", "/api/speech", "admin", async () => void work.speech.stop());
  route("GET", "/api/agent", "person", async () => work.installState());
  route("POST", "/api/agent", "admin", async () => work.installKilo());

  route("GET", "/api/recordings", "person", async ({ library }) => library.list());
  route("PATCH", "/api/recordings/:id", "person", async ({ request, library, params }) =>
    library.update(params.id, await fields(request, 40e6)),
  );
  route("DELETE", "/api/recordings/:id", "person", async ({ user, library, params }) => {
    if (jobs.running(user.id).some((j) => j.about === params.id))
      throw new Problem(409, "Voices is still working on this recording.");
    await library.remove(params.id);
    return {};
  });
  route("GET", "/api/recordings/:id/audio", "person", async ({ request, response, url, library, params }) => {
    const item = await library.read(params.id);
    const file = library.wav(params.id);
    const { size } = await fsp.stat(file);
    const headers = {
      "Content-Type": "audio/wav",
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      ...(url.searchParams.has("download")
        ? { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${item.title.replace(/[/\\:*?"<>|]/g, "-")}.wav`).replace(/['()]/g, escape)}` }
        : {}),
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || "");
    let start = 0,
      end = size - 1;
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else start = Math.max(0, size - Number(range[2]));
      if (start > end || start >= size)
        return void response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    }
    response.writeHead(headers["Content-Range"] ? 206 : 200, { ...headers, "Content-Length": end - start + 1 });
    await pipeline(fs.createReadStream(file, { start, end }), response).catch(() => {});
  });

  // Connections to tools such as Odoo, each person's own, and the Odoo sync in Speakers.
  // Their messages are written for the person; anything unexpected stays in the server's log.
  const tools = new Map();
  const toolsOf = (user, library) => {
    if (!tools.has(user.id)) {
      const connections = connectionStore({
        file: path.join(library.directory, "connections.json"),
        vault: vaultFor(user.id),
        fetchImpl,
      });
      tools.set(user.id, {
        connections,
        odoo: odooSync({ connections, read: library.read, change: library.change, fetchImpl }),
      });
    }
    return tools.get(user.id);
  };
  const tool = (method, address, handler) =>
    route(method, address, "person", async (context) => {
      try {
        return await handler(toolsOf(context.user, context.library), context);
      } catch (error) {
        throw error instanceof Problem || error.code ? error : new Problem(400, error.message);
      }
    });
  tool("GET", "/api/connections", ({ connections }) => connections.list());
  tool("POST", "/api/connections", async ({ connections }, { request }) => connections.save(await fields(request)));
  tool("DELETE", "/api/connections/:id", ({ connections }, { params }) => connections.remove(params.id));
  tool("POST", "/api/connections/:id/test", ({ connections }, { params }) => connections.test(params.id));
  tool("POST", "/api/odoo/find", async ({ odoo }, { request }) => {
    const { connection, names } = await fields(request);
    return odoo.find(connection, names);
  });
  tool("POST", "/api/odoo/apply", async ({ odoo }, { request }) => {
    const { connection, recording, steps } = await fields(request, 1e6);
    return odoo.apply(connection, recording, steps);
  });
  tool("POST", "/api/odoo/address", async ({ odoo }, { request }) => {
    const { connection, contact } = await fields(request);
    return { address: await odoo.address(connection, contact) };
  });

  // A file from the person's computer: kept only until it is converted.
  route("POST", "/api/import", "person", async ({ request, url, user, library }) => {
    if (Number(request.headers["content-length"]) > MAX_IMPORT) throw new Problem(413, "Please choose a file smaller than 8 GB.");
    await library.needSpace();
    const upload = library.cache(`upload-${crypto.randomUUID()}`);
    let size = 0;
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        done(size > MAX_IMPORT ? new Problem(413, "Please choose a file smaller than 8 GB.") : null, chunk);
      },
    });
    try {
      await pipeline(request, limit, fs.createWriteStream(upload, { mode: 0o600 }));
      const title = cleanTitle(url.searchParams.get("title"), "Imported audio");
      return jobs.start(user.id, { lane: "convert", kind: "import", about: path.basename(upload) }, () =>
        library.convert(upload, title).finally(() => fsp.rm(upload, { force: true })),
      );
    } catch (error) {
      await fsp.rm(upload, { force: true });
      throw error;
    }
  });

  // A recording as it happens (see library.cjs).
  route("POST", "/api/streams", "person", async ({ library }) => library.startStream());
  route("GET", "/api/streams", "person", async ({ library }) => library.unfinished(30 * 1000));
  route("POST", "/api/streams/:id/:number", "person", async ({ request, library, params }) => {
    if (!/^\d{1,7}$/.test(params.number)) throw new Problem(400, "Unknown piece.");
    return library.addPiece(params.id, Number(params.number), await body(request, MAX_PIECE));
  });
  route("PUT", "/api/streams/:id", "person", async ({ request, user, library, params }) => {
    const { title } = await fields(request);
    return jobs.start(user.id, { lane: "convert", kind: "finish", about: params.id }, () =>
      library.finishStream(params.id, cleanTitle(title, "Recording")),
    );
  });
  route("DELETE", "/api/streams/:id", "person", async ({ library, params }) => {
    await library.dropStream(params.id);
    return {};
  });

  route("GET", "/api/jobs", "person", async ({ user }) => jobs.running(user.id));
  route("POST", "/api/jobs", "person", async ({ request, user, library }) => {
    const { kind, recording, workflow, question, context } = await fields(request, 400e3);
    await library.read(recording);
    if (kind === "transcribe")
      return jobs.start(user.id, { lane: "speech", kind, about: recording, limit: 5 }, (job) =>
        work.transcribe(library, recording, job),
      );
    if (kind === "note")
      return jobs.start(user.id, { lane: "agent", kind: `note-${workflow}`, about: recording, limit: 1 }, (job) =>
        work.note(library, recording, workflow, question, job),
      );
    if (kind === "names")
      return jobs.start(user.id, { lane: "agent", kind, about: recording, limit: 1 }, (job) =>
        work.names(library, recording, job),
      );
    if (kind === "knowledge")
      return jobs.start(user.id, { lane: "agent", kind, about: recording, limit: 1 }, (job) =>
        work.knowledge(library, recording, context, job),
      );
    throw new Problem(400, "Unknown kind of job.");
  });
  route("GET", "/api/jobs/:id", "person", async ({ user, url, params }) =>
    jobs.get(user.id, params.id, Number(url.searchParams.get("since")) || 0),
  );
  route("DELETE", "/api/jobs/:id", "person", async ({ user, params }) => jobs.cancel(user.id, params.id));

  async function api(request, response, url) {
    const matching = routes.filter((r) => r.pattern.test(url.pathname));
    const found = matching.find((r) => r.method === request.method);
    if (!found) throw new Problem(matching.length ? 405 : 404, "Not found.");
    if (request.method !== "GET") checkSameSite(request);
    let user = auth.session(cookieOf(request));
    if (sso && user) {
      const person = await sso.person(auth.grantOf(cookieOf(request)));
      if (person) user = auth.enter(person);
      else {
        auth.endSession(cookieOf(request));
        user = null;
      }
    }
    if (found.access !== "anyone" && !user) throw new Problem(401, "Sign in to continue.");
    if (found.access === "admin" && !user.admin) throw new Problem(403, "Only an administrator can do this.");
    const value = await found.handler({
      request,
      response,
      url,
      user,
      library: user && found.access !== "anyone" ? libraryOf(user.id) : null,
      params: found.pattern.exec(url.pathname).groups || {},
    });
    if (!response.headersSent) json(response, 200, value);
  }
  async function page(request, response, url) {
    if (!["GET", "HEAD"].includes(request.method)) throw new Problem(405, "Not found.");
    const root = path.resolve(dist);
    let file = path.resolve(root, `.${path.posix.normalize(decodeURIComponent(url.pathname))}`);
    if (file !== root && !file.startsWith(root + path.sep)) throw new Problem(404, "Not found.");
    let stat = await fsp.stat(file).catch(() => null);
    if (file === root || (!stat && !path.extname(file))) {
      file = path.join(root, "index.html");
      stat = await fsp.stat(file).catch(() => null);
    }
    if (!stat?.isFile()) throw new Problem(404, "Not found.");
    response.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
      "Content-Length": stat.size,
      // Built files carry a hash in their name; the page itself is always fetched again.
      "Cache-Control": /[/\\]assets[/\\]/.test(file) ? "public, max-age=31536000, immutable" : "no-cache",
    });
    if (request.method === "HEAD") return void response.end();
    await pipeline(fs.createReadStream(file), response).catch(() => {});
  }
  const server = http.createServer(async (request, response) => {
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    try {
      let url;
      try {
        url = new URL(request.url, "http://voices");
        decodeURIComponent(url.pathname);
      } catch {
        throw new Problem(400, "Bad address.");
      }
      await (url.pathname.startsWith("/api/") ? api : page)(request, response, url);
    } catch (error) {
      const known = error instanceof Problem;
      if (!known && !request.destroyed) console.error(request.method, request.url?.split("?")[0], error);
      if (response.headersSent) return void response.destroy();
      // An upload that was refused isn't read to its end.
      json(response, known ? error.status : 500, { error: known ? error.message : "Something went wrong on the server." }, request.complete ? {} : { Connection: "close" });
    }
  });
  // Long uploads on slow lines are fine; slow headers are not.
  server.requestTimeout = 6 * 3600 * 1000;
  server.headersTimeout = 60 * 1000;

  // Recordings nobody came back to are kept as ordinary recordings after a day.
  async function rescue() {
    for (const { id: userId } of auth.people()) {
      const library = libraryOf(userId);
      for (const stream of await library.unfinished(24 * 3600 * 1000))
        await library
          .finishStream(stream.id, "Interrupted recording")
          .catch(async (error) => {
            console.error("Interrupted recording:", error.message);
            if (error instanceof Problem && error.status !== 507) await library.dropStream(stream.id);
          });
    }
  }
  const sweep = setInterval(() => void rescue().catch((e) => console.error(e)), 3600 * 1000);
  sweep.unref();
  server.on("close", () => {
    clearInterval(sweep);
    jobs.cancelAll();
    work.speech.stop();
  });
  return Object.assign(server, { auth, rescue });
}
module.exports = { createApp, COOKIE };
