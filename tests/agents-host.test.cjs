const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAgentsHost, agentsOn, findSignedIn } = require("../server/agents-host.cjs");

async function start(run, options = {}) {
  const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "voices-host-")), "s");
  const server = createAgentsHost({ find: (id) => (id === "kilo" ? null : `/bin/${id}`), run, ...options });
  await new Promise((r) => server.listen(socket, r));
  return { host: agentsOn(socket), close: () => new Promise((r) => (server.close(r), server.closeAllConnections())) };
}

test("agents outside the container are listed and answer; others can't be started", async () => {
  const seen = [];
  const s = await start(async (id, binary, prompt) => (seen.push([id, binary]), `${id}: ${prompt}`), {
    allowed: ["claude", "hermes", "codex", "kilo", "toString"],
  });
  assert.deepEqual(await s.host.list(), [{ id: "claude", path: "/bin/claude" }, { id: "hermes", path: "/bin/hermes" }]);
  assert.equal(await s.host.run("claude", "Xin chào", () => {}), "claude: Xin chào");
  for (const id of ["codex", "kilo", "toString", "antigravity"])
    await assert.rejects(s.host.run(id, "x", () => {}), /isn't available/);
  assert.deepEqual(seen, [["claude", "/bin/claude"]]);
  await s.close();
  assert.deepEqual(await s.host.list(), [], "a stopped service only means no agents");
});

test("Claude Code is only offered with a sign-in of its own", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voices-claude-"));
  const find = (id) => `/bin/${id}`;
  assert.equal(findSignedIn("claude", {}, find), null);
  assert.equal(findSignedIn("claude", { CLAUDE_CONFIG_DIR: dir }, find), null);
  assert.equal(findSignedIn("claude", { ANTHROPIC_API_KEY: "k" }, find), "/bin/claude");
  fs.writeFileSync(path.join(dir, ".credentials.json"), "{}");
  assert.equal(findSignedIn("claude", { CLAUDE_CONFIG_DIR: dir }, find), "/bin/claude");
  assert.equal(findSignedIn("hermes", {}, find), "/bin/hermes");
});

test("cancelling stops the agent, and its errors come through", async () => {
  let killed;
  const stopped = new Promise((r) => (killed = r));
  const s = await start((id, binary, prompt, folder, onSpawn) =>
    prompt === "fail" ? Promise.reject(new Error("Not signed in.")) : new Promise((_, no) => onSpawn({ kill: () => (killed(), no(new Error("x"))) })),
  );
  await assert.rejects(s.host.run("claude", "fail", () => {}), /Not signed in/);
  let child;
  const answer = s.host.run("claude", "long", (c) => (child = c));
  setTimeout(() => child.kill(), 100);
  await assert.rejects(answer, /Cancelled/);
  await stopped;
  await s.close();
});
