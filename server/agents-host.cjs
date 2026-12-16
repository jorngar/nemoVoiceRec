// Lets Voices in its container use the agents installed on the machine itself. Runs there as
// its own service (deploy/voices-agents.service) and listens on a socket file only. It takes
// a prompt and gives back the answer: which program runs, and with which restrictions, is
// decided here (electron/agents.cjs), never by the request, and no sign-in leaves the machine.
//   VOICES_AGENTS_SOCKET  the socket file
//   VOICES_AGENTS         which agents, separated by commas (default: claude,hermes)
//   CLAUDE_CONFIG_DIR     Claude Code's own sign-in for Voices; it is offered once there is one
//   VOICES_AGENTS_UID     the account in the container that may use it (default: 1000)
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { AGENTS, findAgent, runAgent } = require("../electron/agents.cjs");

const MAX_PROMPT = 4e6;
const AT_ONCE = 2;

// Claude Code is only lent out with a sign-in made for Voices, never with the one of whoever
// uses it on this machine. Looked at each time, so signing in needs no restart.
function findSignedIn(id, env = process.env, find = findAgent) {
  if (id === "claude") {
    const own = env.CLAUDE_CONFIG_DIR && fs.existsSync(path.join(env.CLAUDE_CONFIG_DIR, ".credentials.json"));
    if (!own && !env.ANTHROPIC_API_KEY) return null;
  }
  return find(id);
}

function createAgentsHost({ allowed = ["claude", "hermes"], find = findSignedIn, run = runAgent } = {}) {
  const usable = allowed.filter((id) => Object.hasOwn(AGENTS, id) && id !== "codex");
  let running = 0;
  return http.createServer(async (request, response) => {
    const reply = (status, value) => {
      if (response.destroyed) return;
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    };
    try {
      if (request.method === "GET" && request.url === "/agents")
        return reply(200, usable.map((id) => ({ id, path: find(id) })).filter((a) => a.path));
      const id = /^\/run\/(\w+)$/.exec(request.url)?.[1];
      const binary = request.method === "POST" && usable.includes(id) && find(id);
      if (!binary) return reply(404, { error: "That agent isn't available on this server." });
      if (running >= AT_ONCE) return reply(503, { error: "The agent is busy. Try again in a moment." });
      running++;
      const folder = path.join(os.tmpdir(), `voices-agent-${crypto.randomUUID()}`);
      try {
        const parts = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > MAX_PROMPT) return reply(413, { error: "This transcript is too long." });
          parts.push(chunk);
        }
        const text = await run(id, binary, Buffer.concat(parts).toString("utf8"), folder, (child) =>
          // Cancelled in Voices: the connection closes before there is an answer.
          response.on("close", () => response.writableFinished || child.kill("SIGTERM")),
        );
        reply(200, { text });
      } finally {
        running--;
        fs.rmSync(folder, { recursive: true, force: true });
      }
    } catch (error) {
      console.error("Agent:", error.message);
      reply(500, { error: error.message });
    }
  });
}

// --- The other side, in Voices ---
function ask(socketPath, method, address, body, { timeout = 0, onStart } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, method, path: address, timeout }, (response) => {
      const parts = [];
      response.on("data", (chunk) => parts.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        try {
          resolve({ status: response.statusCode, value: JSON.parse(Buffer.concat(parts).toString("utf8")) });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("No answer.")));
    request.on("error", reject);
    onStart?.(request);
    request.end(body);
  });
}
// Same shape as listAgents' and runAgent's parts that Voices needs.
function agentsOn(socketPath) {
  return {
    list: () =>
      ask(socketPath, "GET", "/agents", undefined, { timeout: 3000 }).then(
        ({ status, value }) => (status === 200 ? value : []),
        () => [],
      ),
    async run(id, prompt, onSpawn) {
      let cancelled = false;
      const { status, value } = await ask(socketPath, "POST", `/run/${id}`, prompt, {
        onStart: (request) =>
          onSpawn({
            kill: () => {
              cancelled = true;
              request.destroy();
            },
          }),
      }).catch((error) => {
        console.error("Agent service:", error.message);
        throw new Error(cancelled ? "Cancelled." : "The agent service on the server isn't answering.");
      });
      if (status !== 200) throw new Error(value?.error || "The agent did not return anything.");
      return value.text;
    },
  };
}
module.exports = { createAgentsHost, agentsOn, findSignedIn };

if (require.main === module) {
  const socket = process.env.VOICES_AGENTS_SOCKET;
  if (!socket) {
    console.error("Set VOICES_AGENTS_SOCKET.");
    process.exit(1);
  }
  const server = createAgentsHost({ allowed: (process.env.VOICES_AGENTS || "claude,hermes").split(",").map((s) => s.trim()) });
  fs.rmSync(socket, { force: true });
  process.umask(0o177); // nobody but the owner, from the first moment
  server.listen(socket, () => {
    process.umask(0o077);
    const uid = Number(process.env.VOICES_AGENTS_UID || 1000);
    fs.chownSync(socket, uid, uid);
    console.log("Agents for Voices on", socket);
  });
  process.on("SIGTERM", () => process.exit(0));
}
