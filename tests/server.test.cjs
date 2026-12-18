const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createApp, COOKIE } = require("../server/app.cjs");
const { createAuth } = require("../server/auth.cjs");
const { createJobs } = require("../server/jobs.cjs");
const { createLibrary } = require("../server/library.cjs");
const { createWork } = require("../server/work.cjs");
const { createFetch } = require("../server/outside.cjs");

const CHEAP = { N: 1024, r: 8, p: 1 };
const PASSWORD = "quiet river morning";
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices-server-"));
const ffmpegPath = [
  process.env.VOICES_FFMPEG,
  path.resolve(".runtime/ffmpeg/darwin-arm64/ffmpeg"),
  "/usr/bin/ffmpeg",
  "/opt/homebrew/bin/ffmpeg",
].find((f) => f && fs.existsSync(f));
const media = { skip: ffmpegPath ? false : "needs FFmpeg" };
// What a browser's MediaRecorder sends: Opus in WebM.
const webm = (seconds = 3) => {
  const file = path.join(temp(), "a.webm");
  execFileSync(ffmpegPath, ["-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:a", "libopus", file]);
  return fs.readFileSync(file);
};

async function start({ agentRunner, fetchImpl } = {}) {
  const data = temp(),
    dist = temp();
  fs.writeFileSync(path.join(dist, "index.html"), "<title>Voices</title>");
  fs.mkdirSync(path.join(dist, "assets"));
  fs.writeFileSync(path.join(dist, "assets/a.js"), "1");
  const auth = createAuth({ directory: data, cost: CHEAP });
  const work = createWork({ data, agentRunner });
  const app = createApp({ data, dist, ffmpegPath, auth, work, trustProxy: true, ...(fetchImpl ? { fetchImpl } : {}) });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.address().port}`;
  // One browser: keeps its cookie and adds the header the interface adds.
  const browser = (place = "198.51.100.1") => {
    const b = {
      cookie: "",
      async send(method, url, body, headers = {}) {
        const response = await fetch(base + url, {
          method,
          body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
          headers: {
            ...(Buffer.isBuffer(body) || body === undefined ? {} : { "Content-Type": "application/json" }),
            "X-Voices": "1",
            "X-Forwarded-For": place,
            ...(b.cookie ? { Cookie: b.cookie } : {}),
            ...headers,
          },
        });
        const set = response.headers.get("set-cookie");
        if (set) b.cookie = set.split(";")[0];
        const bytes = Buffer.from(await response.arrayBuffer());
        const json = /json/.test(response.headers.get("content-type") || "");
        return { status: response.status, headers: response.headers, set, bytes, body: json ? JSON.parse(bytes) : null };
      },
      async finished(job) {
        for (let i = 0; i < 400; i++) {
          const { body } = await b.send("GET", `/api/jobs/${job.id}`);
          if (!["waiting", "running"].includes(body.state)) return body;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error("job never finished");
      },
    };
    return b;
  };
  const person = async (email, admin = false) => {
    const { user, link } = auth.add({ email, admin });
    const b = browser();
    const used = await b.send("POST", "/api/link/use", { link, password: PASSWORD });
    assert.equal(used.status, 200);
    return Object.assign(b, { user, link });
  };
  return { app, auth, data, base, browser, person, close: () => new Promise((r) => (app.close(r), app.closeAllConnections())) };
}

test("without signing in, only the sign-in page and sign-in itself answer", async () => {
  const s = await start();
  const b = s.browser();
  for (const [method, url] of [
    ["GET", "/api/recordings"],
    ["GET", "/api/settings"],
    ["GET", "/api/people"],
    ["GET", "/api/streams"],
    ["GET", "/api/jobs"],
    ["GET", "/api/speech"],
    ["GET", "/api/languages"],
    ["GET", "/api/recordings/00000000-0000-4000-8000-000000000000/audio"],
    ["POST", "/api/streams"],
    ["POST", "/api/import"],
    ["POST", "/api/jobs"],
    ["POST", "/api/people"],
    ["POST", "/api/speech"],
    ["PATCH", "/api/settings"],
  ])
    assert.equal((await b.send(method, url)).status, 401, `${method} ${url}`);
  assert.deepEqual((await b.send("GET", "/api/me")).body, { user: null });
  b.cookie = `${COOKIE}=made-up`;
  assert.equal((await b.send("GET", "/api/recordings")).status, 401);
  const page = await b.send("GET", "/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  for (const url of ["/../accounts.json", "/%2e%2e/accounts.json", "/..%2faccounts.json", "/assets/../../accounts.json"])
    assert.ok(!(await b.send("GET", url)).bytes.includes("password"), url);
  assert.equal((await b.send("GET", "/assets/missing.js")).status, 404);
  await s.close();
});

test("a link lets someone choose a password once; the session cookie is out of scripts' reach", async () => {
  const s = await start();
  const { link } = s.auth.add({ email: "Ana@Example.com ", name: "Ana Ruiz" });
  const b = s.browser();
  assert.deepEqual((await b.send("POST", "/api/link", { link })).body, { email: "ana@example.com", name: "Ana Ruiz" });
  for (const weak of ["short", "aaaaaaaaaaaaaaaa", "ana@example.com"])
    assert.equal((await b.send("POST", "/api/link/use", { link, password: weak })).status, 400, weak);
  const used = await b.send("POST", "/api/link/use", { link, password: PASSWORD });
  for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "__Host-"]) assert.ok(used.set.includes(flag), flag);
  assert.equal((await b.send("GET", "/api/me")).body.user.email, "ana@example.com");
  assert.equal((await s.browser().send("POST", "/api/link/use", { link, password: PASSWORD })).status, 410);
  // Nothing in the file lets anyone in.
  const saved = fs.readFileSync(path.join(s.data, "accounts.json"), "utf8");
  for (const secret of [PASSWORD, link, b.cookie.split("=")[1]]) assert.ok(!saved.includes(secret));
  assert.equal(fs.statSync(path.join(s.data, "accounts.json")).mode & 0o777, 0o600);
  const before = b.cookie;
  await b.send("POST", "/api/sign-out");
  b.cookie = before;
  assert.equal((await b.send("GET", "/api/recordings")).status, 401, "the old cookie is worthless");
  await s.close();
});

test("guessing passwords gets slower, without locking the person out elsewhere", async () => {
  const s = await start();
  await s.person("ana@example.com");
  const attacker = s.browser("203.0.113.9");
  const wrong = { email: "ana@example.com", password: "not the password" };
  const first = await attacker.send("POST", "/api/sign-in", wrong);
  const unknown = await attacker.send("POST", "/api/sign-in", { email: "nobody@example.com", password: "x" });
  assert.equal(first.status, 401);
  assert.deepEqual(first.body, unknown.body, "an unknown address gets the same answer");
  for (let i = 0; i < 4; i++) await attacker.send("POST", "/api/sign-in", wrong);
  const slowed = await attacker.send("POST", "/api/sign-in", { email: "ana@example.com", password: PASSWORD });
  assert.equal(slowed.status, 429, "even the right password waits");
  assert.equal((await s.browser("198.51.100.7").send("POST", "/api/sign-in", { email: "ana@example.com", password: PASSWORD })).status, 200);
  await s.close();
});

test("changing or resetting a password signs other browsers out", async () => {
  const s = await start();
  const ana = await s.person("ana@example.com");
  const phone = s.browser();
  await phone.send("POST", "/api/sign-in", { email: "ana@example.com", password: PASSWORD });
  assert.equal((await ana.send("POST", "/api/password", { current: "wrong one here", next: "another good one" })).status, 400);
  assert.equal((await ana.send("POST", "/api/password", { current: PASSWORD, next: "another good one" })).status, 200);
  assert.equal((await ana.send("GET", "/api/recordings")).status, 200);
  assert.equal((await phone.send("GET", "/api/recordings")).status, 401);
  const link = s.auth.createLink(ana.user.id);
  await s.browser().send("POST", "/api/link/use", { link, password: "third time lucky" });
  assert.equal((await ana.send("GET", "/api/recordings")).status, 401);
  await s.close();
});

test("the command line and the running server share the accounts file", async () => {
  const s = await start();
  const ana = await s.person("ana@example.com");
  createAuth({ directory: s.data, cost: CHEAP }).add({ email: "ben@example.com" });
  assert.deepEqual(s.auth.people().map((p) => p.email), ["ana@example.com", "ben@example.com"]);
  assert.equal((await ana.send("GET", "/api/recordings")).status, 200);
  await s.close();
});

test("other websites can't act through a signed-in browser", async () => {
  const s = await start();
  const ana = await s.person("ana@example.com");
  const plain = await fetch(`${s.base}/api/streams`, { method: "POST", headers: { Cookie: ana.cookie } });
  assert.equal(plain.status, 403, "without the header only Voices' own page can add");
  assert.equal((await ana.send("POST", "/api/streams", undefined, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await ana.send("POST", "/api/streams", undefined, { Origin: s.base })).status, 200);
  await s.close();
});

test("administrators manage people; others can't, and the last administrator stays", async () => {
  const s = await start();
  const boss = await s.person("boss@example.com", true),
    ana = await s.person("ana@example.com");
  for (const [method, url, body] of [
    ["GET", "/api/people"],
    ["POST", "/api/people", { email: "x@example.com", admin: true }],
    ["POST", `/api/people/${boss.user.id}/link`, {}],
    ["DELETE", `/api/people/${boss.user.id}`],
    ["POST", "/api/speech", {}],
    ["POST", "/api/agent", {}],
    ["PATCH", "/api/settings", { agent: "claude" }],
  ])
    assert.equal((await ana.send(method, url, body)).status, 403, `${method} ${url}`);
  const added = await boss.send("POST", "/api/people", { email: "cy@example.com", name: "Cy" });
  assert.equal(added.body.user.admin, false);
  assert.equal((await s.browser().send("POST", "/api/link", { link: added.body.link })).status, 200);
  assert.equal((await boss.send("DELETE", `/api/people/${boss.user.id}`)).status, 400);
  const folder = path.join(s.data, "people", ana.user.id);
  await ana.send("GET", "/api/recordings");
  assert.ok(fs.existsSync(folder));
  assert.equal((await boss.send("DELETE", `/api/people/${ana.user.id}`)).status, 200);
  assert.ok(!fs.existsSync(folder), "their recordings are gone");
  assert.equal((await ana.send("GET", "/api/recordings")).status, 401);
  // Codex could read other people's files, so it is never offered.
  const settings = (await boss.send("GET", "/api/settings")).body;
  assert.ok(!settings.agents.some((a) => a.id === "codex"));
  assert.equal((await boss.send("PATCH", "/api/settings", { agent: "codex" })).status, 400);
  await s.close();
});

test("a recording streams in, survives lost answers, plays back, and is its owner's alone", media, async () => {
  const s = await start();
  const ana = await s.person("ana@example.com"),
    ben = await s.person("ben@example.com");
  const audio = webm(),
    size = Math.ceil(audio.length / 5);
  const pieces = Array.from({ length: 5 }, (_, i) => audio.subarray(i * size, (i + 1) * size));
  const { id } = (await ana.send("POST", "/api/streams")).body;
  assert.equal((await ana.send("POST", `/api/streams/${id}/0`, pieces[0])).body.next, 1);
  assert.equal((await ana.send("POST", `/api/streams/${id}/0`, pieces[0])).body.next, 1, "sent twice, kept once");
  assert.equal((await ana.send("POST", `/api/streams/${id}/3`, pieces[3])).status, 409, "a gap is refused");
  assert.equal((await ben.send("POST", `/api/streams/${id}/1`, pieces[1])).status, 410);
  assert.equal((await ben.send("PUT", `/api/streams/${id}`, { title: "x" })).body.state !== "done", true);
  // A crash after the audio was written but before it was noted: the piece comes again.
  fs.appendFileSync(path.join(s.data, "people", ana.user.id, "incoming", `${id}.audio`), pieces[1]);
  for (let i = 1; i < 5; i++) await ana.send("POST", `/api/streams/${id}/${i}`, pieces[i]);
  const done = await ana.finished((await ana.send("PUT", `/api/streams/${id}`, { title: "Stand-up" })).body);
  assert.equal(done.state, "done", done.error);
  const item = done.result;
  assert.equal(item.title, "Stand-up");
  assert.ok(Math.abs(item.duration - 3) < 0.1, String(item.duration));
  assert.ok(Math.max(...item.peaks) > 0.05);
  assert.deepEqual(fs.readdirSync(path.join(s.data, "people", ana.user.id, "incoming")), []);
  assert.equal((await ana.send("POST", `/api/streams/${id}/5`, pieces[0])).status, 410);

  const url = `/api/recordings/${item.id}`;
  const whole = await ana.send("GET", `${url}/audio`);
  assert.equal(whole.bytes.toString("ascii", 0, 4), "RIFF");
  const part = await ana.send("GET", `${url}/audio`, undefined, { Range: "bytes=44-143" });
  assert.equal(part.status, 206);
  assert.deepEqual(part.bytes, whole.bytes.subarray(44, 144));
  assert.equal((await ana.send("GET", `${url}/audio`, undefined, { Range: "bytes=99999999-" })).status, 416);

  for (const [method, u, body] of [
    ["GET", `${url}/audio`],
    ["PATCH", url, { title: "Mine now" }],
    ["DELETE", url],
    ["POST", "/api/jobs", { kind: "transcribe", recording: item.id }],
  ])
    assert.equal((await ben.send(method, u, body)).status, 404, `${method} ${u}`);
  assert.equal((await ben.send("GET", `/api/jobs/${done.id}`)).status, 404);
  assert.deepEqual((await ben.send("GET", "/api/recordings")).body, []);

  const changed = (await ana.send("PATCH", url, { title: "Renamed", favorite: true, duration: 1, id: "x" })).body;
  assert.deepEqual([changed.title, changed.favorite, changed.id], ["Renamed", true, item.id]);
  assert.ok(Math.abs(changed.duration - 3) < 0.1, "only what the window may change changes");
  assert.equal((await ana.send("DELETE", url)).status, 400, "only from Recently deleted");
  await ana.send("PATCH", url, { deleted: true });
  assert.equal((await ana.send("DELETE", url)).status, 200);
  assert.deepEqual(fs.readdirSync(path.join(s.data, "people", ana.user.id, "recordings")), []);
  await s.close();
});

test("a recording whose tab closed can still be saved, and is kept by itself after a day", media, async () => {
  let time = Date.now();
  const directory = temp();
  const library = createLibrary({ directory, ffmpegPath, now: () => time });
  const audio = webm();
  const { id } = await library.startStream();
  await library.addPiece(id, 0, audio.subarray(0, Math.floor(audio.length * 0.7)));
  assert.deepEqual(await library.unfinished(30000), []);
  time += 60000;
  assert.equal((await library.unfinished(30000))[0].id, id);
  const item = await library.finishStream(id, "Interrupted recording");
  assert.ok(item.duration > 1 && item.duration < 3, "what had arrived is there");
  assert.deepEqual(await library.unfinished(0), []);
});

test("an uploaded playlist can't make the server read other files or fetch addresses", media, async () => {
  const s = await start();
  const ana = await s.person("ana@example.com");
  const secret = path.join(temp(), "secret.wav");
  execFileSync(ffmpegPath, ["-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=2", secret]);
  let fetched = 0;
  const trap = http.createServer((_q, r) => (fetched++, r.end())).listen(0, "127.0.0.1");
  await new Promise((r) => trap.once("listening", r));
  const traps = [
    `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${secret}\n#EXT-X-ENDLIST\n`,
    `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:${trap.address().port}/a.ts\n#EXT-X-ENDLIST\n`,
    `ffconcat version 1.0\nfile '${secret}'\n`,
  ];
  for (const text of traps) {
    const job = await ana.send("POST", "/api/import?title=x", Buffer.from(text));
    const done = await ana.finished(job.body);
    assert.equal(done.state, "done");
    assert.equal(done.result, null, "not read as media");
  }
  assert.equal(fetched, 0);
  assert.deepEqual((await ana.send("GET", "/api/recordings")).body, []);
  const real = await ana.finished((await ana.send("POST", "/api/import?title=Interview", webm(1))).body);
  assert.equal(real.result.title, "Interview");
  assert.deepEqual(fs.readdirSync(path.join(s.data, "people", ana.user.id, "cache")), [], "uploads are not kept");
  trap.close();
  await s.close();
});

test("notes are written by the server's agent, one at a time per person, and can be cancelled", async () => {
  const prompts = [];
  let release;
  const agentRunner = (id, binary, prompt, folder, onSpawn) =>
    new Promise((resolve, reject) => {
      prompts.push({ id, binary, prompt, folder });
      onSpawn({ kill: () => reject(new Error("killed")) });
      release = () => resolve("## Overview\nAll good.");
    });
  const s = await start({ agentRunner });
  fs.writeFileSync(path.join(s.data, "server.json"), JSON.stringify({ agent: "claude", agentPaths: { claude: "/opt/claude" } }));
  const ana = await s.person("ana@example.com");
  const settings = (await ana.send("GET", "/api/settings")).body;
  assert.deepEqual(settings.agents.map((a) => [a.id, a.path]), [["claude", "installed"]], "no server paths for non-administrators");
  const id = "11111111-1111-4111-8111-111111111111";
  const item = { id, title: "Launch", createdAt: "2026-12-14T09:00:00Z", duration: 9, peaks: [], turns: [], speakers: { speaker_1: "Ana" }, transcribed: false };
  const save = (extra) => fs.writeFileSync(path.join(s.data, "people", ana.user.id, "recordings", `${id}.json`), JSON.stringify({ ...item, ...extra }));
  save({});
  const early = await ana.finished((await ana.send("POST", "/api/jobs", { kind: "note", recording: id, workflow: "summary" })).body);
  assert.match(early.error, /Transcribe this recording first/);
  save({ transcribed: true, turns: [{ start: 0, end: 9, speaker: "speaker_1", text: "The launch is on Friday." }] });
  const until = async (n) => { while (prompts.length < n) await new Promise((r) => setTimeout(r, 5)); };
  const job = (await ana.send("POST", "/api/jobs", { kind: "note", recording: id, workflow: "summary" })).body;
  await until(1);
  assert.match(prompts[0].prompt, /The launch is on Friday/);
  assert.equal((await ana.send("POST", "/api/jobs", { kind: "note", recording: id, workflow: "summary" })).body.id, job.id, "asking again joins the same job");
  assert.equal((await ana.send("POST", "/api/jobs", { kind: "note", recording: id, workflow: "minutes" })).status, 429);
  release();
  const done = await ana.finished(job);
  assert.equal(done.result.summary.text, "## Overview\nAll good.");
  assert.equal(done.result.summary.agent, "Claude Code");
  const second = (await ana.send("POST", "/api/jobs", { kind: "note", recording: id, workflow: "minutes" })).body;
  await until(2);
  await ana.send("DELETE", `/api/jobs/${second.id}`);
  assert.equal((await ana.finished(second)).state, "cancelled");
  assert.equal((await ana.send("POST", "/api/jobs", { kind: "note", recording: id, workflow: "constructor" })).body.state !== "done", true);
  await s.close();
});

test("the knowledge base plan comes from the server's agent; the vault itself stays in the browser", async () => {
  const prompts = [];
  const agentRunner = async (id, binary, prompt) => {
    prompts.push(prompt);
    return '<body>\n## Summary\nMet [[Ana Ruiz]].\n```dataviewjs\nx\n```\n</body>\n{"title": "Launch plan", "description": "Friday launch", "tags": ["meeting"], "entities": [{"name": "Ana Ruiz", "type": "person", "page": "p1", "speaker": "Speaker 1", "facts": ["Launches on Friday. [00:00:00]"]}]}';
  };
  const s = await start({ agentRunner });
  fs.writeFileSync(path.join(s.data, "server.json"), JSON.stringify({ agent: "claude", agentPaths: { claude: "/opt/claude" } }));
  const ana = await s.person("ana@example.com");
  const id = "22222222-2222-4222-8222-222222222222";
  const item = { id, title: "Launch", createdAt: "2026-12-14T09:00:00Z", duration: 9, peaks: [], speakers: { speaker_1: "Ana Ruiz" }, transcribed: true, turns: [{ start: 0, end: 9, speaker: "speaker_1", text: "The launch is on Friday." }] };
  const folder = path.join(s.data, "people", ana.user.id, "recordings");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify(item));
  try {
  const context = { vault: "Company", pages: [{ id: "p1", title: "Ana Ruiz", kind: "entity", text: "# Ana Ruiz\nWorks at Acme." }], catalog: ["Acme"] };
  const done = await ana.finished((await ana.send("POST", "/api/jobs", { kind: "knowledge", recording: id, context })).body);
  assert.equal(done.state, "done", done.error);
  assert.equal(done.result.title, "Launch plan");
  assert.deepEqual([done.result.entities[0].page, done.result.entities[0].speaker], ["p1", "speaker_1"]);
  assert.equal(done.result.agent, "Claude Code");
  assert.doesNotMatch(done.result.body, /dataviewjs/);
  assert.match(prompts[0], /<page id="p1" title="Ana Ruiz" kind="entity">\n# Ana Ruiz\nWorks at Acme\./);
  assert.match(prompts[0], /The launch is on Friday/);
  const huge = { ...context, pages: [{ id: "p1", title: "x", kind: "entity", text: "x".repeat(500e3) }] };
  assert.equal((await ana.send("POST", "/api/jobs", { kind: "knowledge", recording: id, context: huge })).status, 413);
  assert.equal(prompts.length, 1, "nothing too large reaches the agent");
  // The recording notes where it went, in a checked form only.
  const marked = await ana.send("PATCH", `/api/recordings/${id}`, { knowledge: { addedAt: "2026-12-15T10:00:00Z", vault: "Company", meeting: "wiki/sources/launch.md", pages: 4, extra: "<script>" } });
  assert.deepEqual(marked.body.knowledge, { addedAt: "2026-12-15T10:00:00.000Z", vault: "Company", meeting: "wiki/sources/launch.md", pages: 4 });
  assert.equal((await ana.send("PATCH", `/api/recordings/${id}`, { knowledge: { addedAt: "not a date" } })).body.knowledge, undefined);
  } finally {
    await s.close();
  }
});

test("transcriptions wait their turn and say how many are ahead", async () => {
  const jobs = createJobs({ lanes: { speech: 1 } });
  const ends = [];
  const work = () => new Promise((resolve) => ends.push(resolve));
  const a = jobs.start("ana", { lane: "speech", kind: "t", about: "1" }, work);
  const b = jobs.start("ben", { lane: "speech", kind: "t", about: "2" }, work);
  const c = jobs.start("cy", { lane: "speech", kind: "t", about: "3" }, work);
  assert.equal(jobs.get("ana", a.id).state, "running");
  assert.equal(jobs.get("ben", b.id).ahead, 1);
  assert.equal(jobs.get("cy", c.id).ahead, 2);
  jobs.cancel("ben", b.id);
  assert.equal(jobs.get("cy", c.id).ahead, 1);
  await new Promise((r) => setImmediate(r));
  ends[0]("ok");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(jobs.get("ana", a.id).result, "ok");
  assert.equal(jobs.get("cy", c.id).state, "running");
  assert.throws(() => jobs.get("ben", a.id), /no longer known/);
});

test("connections and the Odoo sync work as in the desktop app, and are each person's own", async () => {
  const asked = [];
  const odoo = http
    .createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      asked.push({ url: request.url, body, key: request.headers.authorization });
      const send = (value) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      if (request.headers.authorization !== "bearer ana-odoo-key") return response.writeHead(401, { "Content-Type": "application/json" }).end('{"message":"Invalid apikey"}');
      if (request.url.endsWith("/context_get")) return send({});
      if (request.url.endsWith("/search_read")) return send([{ id: 5, name: "Ana Ruiz", email: "ana@acme.com", phone: false, function: false, commercial_company_name: false }]);
      if (request.url.endsWith("/create")) return send([42]);
      if (request.url.endsWith("/message_post")) return send([900]);
      response.writeHead(404).end();
    })
    .listen(0, "127.0.0.1");
  await new Promise((r) => odoo.once("listening", r));
  const url = `http://127.0.0.1:${odoo.address().port}`;
  const s = await start({ fetchImpl: createFetch({ allowPrivate: true }) });
  const ana = await s.person("ana@example.com"),
    ben = await s.person("ben@example.com");
  const [saved] = (await ana.send("POST", "/api/connections", { kind: "odoo", name: "Acme", url, database: "acme", secret: "ana-odoo-key" })).body;
  assert.equal(saved.hasSecret, true);
  assert.ok(!JSON.stringify(saved).includes("ana-odoo-key"));
  const file = path.join(s.data, "people", ana.user.id, "connections.json");
  assert.ok(!fs.readFileSync(file, "utf8").includes("ana-odoo-key"));
  assert.equal((await ana.send("POST", `/api/connections/${saved.id}/test`, {})).body.ok, true);
  const wrong = await ana.send("POST", "/api/connections", { kind: "odoo", url: "ftp://x", secret: "k" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /must start with https/);

  const id = "22222222-2222-4222-8222-222222222222";
  await ana.send("GET", "/api/recordings");
  fs.writeFileSync(
    path.join(s.data, "people", ana.user.id, "recordings", `${id}.json`),
    JSON.stringify({ id, title: "Launch", createdAt: "2026-12-14T09:00:00Z", duration: 9, peaks: [], turns: [], speakers: { speaker_1: "Ana", speaker_2: "Ben" } }),
  );
  assert.equal((await ana.send("POST", "/api/odoo/find", { connection: saved.id, names: ["Ana", ""] })).body[0][0].name, "Ana Ruiz");
  const steps = [
    { speaker: "speaker_1", contact: 5, contactName: "Ana Ruiz", note: "Owns the build." },
    { speaker: "speaker_2", create: "Ben" },
  ];
  const done = (await ana.send("POST", "/api/odoo/apply", { connection: saved.id, recording: id, steps })).body;
  assert.deepEqual(done.results.map((r) => [r.speaker, r.ok, r.id, r.created, r.noted]), [["speaker_1", true, 5, false, true], ["speaker_2", true, 42, true, false]]);
  assert.equal(done.recording.odoo.contacts.speaker_2.name, "Ben");
  assert.equal((await ana.send("POST", "/api/odoo/apply", { connection: saved.id, recording: id, steps: [{ speaker: "speaker___proto__", create: "x" }] })).status, 400);
  assert.ok((await ana.send("POST", "/api/odoo/address", { connection: saved.id, contact: 5 })).body.address.startsWith(url));

  const before = asked.length;
  assert.deepEqual((await ben.send("GET", "/api/connections")).body, []);
  for (const [u, body] of [
    [`/api/connections/${saved.id}/test`, {}],
    ["/api/odoo/find", { connection: saved.id, names: ["Ana"] }],
    ["/api/odoo/address", { connection: saved.id, contact: 5 }],
  ])
    assert.equal((await ben.send("POST", u, body)).status, 400, u);
  assert.equal((await ben.send("POST", "/api/odoo/apply", { connection: saved.id, recording: id, steps })).status, 404);
  assert.equal(asked.length, before, "nothing was sent with Ana's key");
  odoo.close();
  await s.close();

  // As it ships, the server doesn't contact its own network.
  const strict = await start();
  const cy = await strict.person("cy@example.com");
  const [inside] = (await cy.send("POST", "/api/connections", { kind: "other", url: strict.base, secret: "k" })).body;
  const check = (await cy.send("POST", `/api/connections/${inside.id}/test`, {})).body;
  assert.equal(check.ok, false);
  assert.match(check.message, /Couldn't reach/);
  await strict.close();
});
