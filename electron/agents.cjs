// Runs a note-writing prompt through the user's own agent harness (Hermes, Claude Code,
// Codex, Antigravity or Codewhale/DeepSeek TUI) as a single non-interactive turn, on this
// computer or on a server over SSH.
// The transcript is untrusted text, so every harness is started with as little reach as its
// command line allows, in an empty working directory, and only its final message is kept.
const { spawnBackground } = require("./background.cjs");
const {
  PROMPT,
  REMOTE_ARGUMENT_LIMIT,
  serverLabel,
  agentScript,
  commandScript,
  connectionProblem,
  startOnServer,
  runOnServer,
  stopOnServer,
} = require("./remote.cjs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
// Antigravity's print mode would otherwise run commands, write files and browse. These
// session-only settings deny every command, file, web and MCP action (deny always wins), and
// "strict" makes any other tool ask for approval, which print mode cannot do, so it is refused.
const ANTIGRAVITY_SETTINGS = {
  toolPermission: "strict",
  permissions: {
    deny: [
      "command(*)",
      "read_file(*)",
      "write_file(*)",
      "mcp(*)",
      "read_url(*)",
      "execute_url(*)",
      "download_url(*)",
    ],
  },
};
// `args(prompt)` builds the command line; `input` says how the prompt travels:
// "file" (prompt.txt in the working directory), "stdin", or "argument".
// Optional `parse(stdout)` turns structured output into { text, conversation }, and
// `forget(conversation)` gives the command line that deletes the conversation afterwards.
const AGENTS = {
  hermes: {
    name: "Hermes",
    limits: "Hermes gets no tools for this.",
    commands: ["hermes"],
    input: "file",
    // An empty --toolsets falls back to all CLI tools and one-shot mode bypasses approvals,
    // so the harmless `todo` toolset is named; rules and memory are not injected.
    args: () => [
      "chat",
      "--query-file",
      "prompt.txt",
      "--oneshot",
      "--quiet",
      "--toolsets",
      "todo",
      "--ignore-rules",
    ],
  },
  claude: {
    name: "Claude Code",
    limits: "Claude Code gets no tools for this.",
    commands: ["claude"],
    input: "stdin",
    // No built-in tools, no MCP servers, no skills or commands, nothing saved to history.
    args: () => [
      "--print",
      "--tools",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
    ],
  },
  codex: {
    name: "Codex",
    limits:
      "Codex cannot run without its shell, so it runs in its read-only sandbox: it could read files, but cannot change them or use the network.",
    commands: ["codex"],
    input: "stdin",
    // Codex cannot run without its shell tool; the read-only sandbox (no writes, no
    // network) in an empty directory is the tightest it offers.
    args: () => [
      "exec",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--ephemeral",
      "-",
    ],
  },
  antigravity: {
    name: "Antigravity",
    limits:
      "Antigravity's tools are switched off for this: it cannot run commands, read or change files, browse or use MCP servers. Its saved conversation is deleted afterwards.",
    commands: ["agy"],
    input: "argument",
    // Print mode takes the prompt as the value of --print (it has no stdin route for plain
    // text). JSON output keeps the answer apart from status lines and reports failures.
    args: (prompt) => [
      "--settings",
      JSON.stringify(ANTIGRAVITY_SETTINGS),
      "--disable-slash-commands",
      "--output-format",
      "json",
      `--print=${prompt}`,
    ],
    parse: (output) => {
      const line = output
        .split("\n")
        .reverse()
        .find((l) => l.trim().startsWith("{"));
      if (!line) return null;
      const result = JSON.parse(line);
      const conversation = /^[\w-]{8,64}$/.test(result?.conversation_id || "")
        ? result.conversation_id
        : null;
      if (result.status !== "SUCCESS" || !String(result.response || "").trim())
        return {
          conversation,
          error: result.error || "Antigravity did not return anything.",
        };
      return { conversation, text: String(result.response).trim() };
    },
    // Print mode keeps every conversation; this one holds the transcript, so it goes.
    forget: (conversation) => ["conversations", "clean", "--yes", conversation],
  },
  kilo: {
    name: "Kilo Code",
    limits:
      "Kilo Code's tools are switched off for this and its saved session is deleted afterwards. It uses Kilo's free models (Auto Free), which may send the transcript to providers that log it and use it to improve their services: don't use it for confidential meetings.",
    commands: ["kilo", "kilocode"],
    input: "stdin",
    // Voices can install it (see tools.cjs); the free models need no account.
    installable: true,
    // Every tool denied (checked: without this, a transcript line can make it run commands);
    // no sharing, no session upload, no project, plugin or Claude Code settings picked up.
    env: {
      KILO_CONFIG_CONTENT: JSON.stringify({ permission: { "*": "deny" } }),
      KILO_DISABLE_SHARE: "1",
      KILO_DISABLE_SESSION_INGEST: "1",
      KILO_DISABLE_AUTOUPDATE: "1",
      KILO_DISABLE_PROJECT_CONFIG: "1",
      KILO_DISABLE_EXTERNAL_SKILLS: "1",
      KILO_DISABLE_CLAUDE_CODE: "1",
      KILO_DISABLE_CLAUDE_CODE_PROMPT: "1",
      KILO_DISABLE_CLAUDE_CODE_SKILLS: "1",
      KILO_DISABLE_LSP_DOWNLOAD: "1",
      KILO_DISABLE_CODEBASE_INDEXING: "1",
    },
    args: () => ["run", "--pure", "--format", "json", "-m", "kilo/kilo-auto/free"],
    // JSON events, one per line: the answer is in "text" parts, failures in "error".
    parse: (output) => {
      let conversation = null,
        error = null;
      const parts = [];
      for (const line of output.split("\n")) {
        if (!line.startsWith("{")) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (/^ses_[\w-]{8,64}$/.test(event.sessionID || "")) conversation = event.sessionID;
        if (event.type === "text" && event.part?.text) parts.push(event.part.text);
        if (event.type === "error")
          error = String(event.error?.data?.message || event.error?.name || "Kilo Code stopped.").slice(0, 300);
      }
      const text = parts.join("").trim();
      if (text) return { conversation, text };
      if (error || conversation)
        return { conversation, error: error || "Kilo Code did not return anything." };
      return null;
    },
    forget: (conversation) => ["session", "delete", conversation],
  },
  deepseek: {
    name: "DeepSeek (Codewhale)",
    limits: "Codewhale gets no tools for this.",
    commands: ["codewhale", "deepseek"],
    input: "argument",
    // `exec` without --auto answers without using tools.
    args: (prompt) => ["exec", prompt],
  },
};
// The longest prompt that can be passed as one command-line argument: Windows counts
// characters (32,767 per command line), macOS bytes (1 MB for arguments and environment).
const ARGUMENT_LIMIT = process.platform === "win32" ? 30000 : 900000;
const argumentSize = (text) =>
  process.platform === "win32" ? text.length : Buffer.byteLength(text);
// Apps opened from Finder get a minimal PATH, so the usual install locations are searched too.
function searchPath() {
  const home = os.homedir();
  return [
    ...(process.platform === "win32"
      ? []
      : [
          path.join(home, ".local/bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
          path.join(home, ".npm-global/bin"),
          path.join(home, ".bun/bin"),
          path.join(home, ".cargo/bin"),
          path.join(home, ".volta/bin"),
          "/usr/bin",
          "/bin",
        ]),
    ...(process.env.PATH || "").split(path.delimiter),
  ].filter((dir, i, all) => dir && all.indexOf(dir) === i);
}
// Windows: only real executables (a .cmd shim cannot be started without a shell).
function findAgent(id, exists = require("node:fs").existsSync) {
  for (const command of AGENTS[id].commands)
    for (const dir of searchPath()) {
      const candidate = path.join(
        dir,
        process.platform === "win32" ? `${command}.exe` : command,
      );
      if (exists(candidate)) return candidate;
    }
  return null;
}
// Chosen path first (legacy `hermesPath` included), then whatever is installed.
function agentPath(settings, id) {
  return (
    settings.agentPaths?.[id] ||
    (id === "hermes" && settings.hermesPath) ||
    findAgent(id)
  );
}
// Agents on the server: the path entered in Settings, else what the last check found there.
const serverAgentPath = (settings, id) =>
  settings.serverAgentPaths?.[id] || settings.serverFound?.[id] || null;
const agentServer = (settings) =>
  settings.agentRunsOn === "server" && settings.agentServer?.host
    ? settings.agentServer
    : null;
function listAgents(settings) {
  const server = agentServer(settings);
  return Object.entries(AGENTS).map(([id, agent]) => ({
    id,
    name: agent.name,
    limits: agent.limits,
    path: server ? serverAgentPath(settings, id) : agentPath(settings, id),
    ...(server ? { server: serverLabel(server) } : {}),
    ...(agent.installable && !server ? { installable: true } : {}),
  }));
}
// The saved choice, else the first harness found on this computer, else Kilo Code, which
// Voices can install and whose free models need no account.
function currentAgent(settings) {
  if (settings.agent in AGENTS) return settings.agent;
  return listAgents(settings).find((agent) => agent.path)?.id || "kilo";
}
// Runs on this computer, or with `server` on that server over SSH (see remote.cjs).
async function runAgent(id, binary, prompt, workDirectory, onSpawn, server = null) {
  const agent = AGENTS[id];
  if (
    agent.input === "argument" &&
    (server
      ? Buffer.byteLength(prompt) > REMOTE_ARGUMENT_LIMIT
      : argumentSize(prompt) > ARGUMENT_LIMIT)
  )
    throw new Error(
      `This transcript is too long to hand to ${agent.name}, which takes its prompt on the command line. Choose another agent in Settings.`,
    );
  const promptFile = path.join(workDirectory, "prompt.txt");
  let child, options, remotePid, stopped = false;
  if (server) {
    child = startOnServer(
      server,
      agentScript(binary, agent.args(PROMPT), agent.input, agent.env),
    );
    // Cancelling stops the agent on the server too, not just the connection.
    onSpawn({
      kill: (signal) => {
        stopped = true;
        if (remotePid) stopOnServer(server, remotePid);
        child.kill(signal);
      },
    });
  } else {
    await fs.mkdir(workDirectory, { recursive: true });
    if (agent.input === "file") await fs.writeFile(promptFile, prompt);
    options = {
      cwd: workDirectory,
      shell: false,
      env: {
        ...process.env,
        ...agent.env,
        NO_COLOR: "1",
        // Launchers are often scripts that need bash, node or Homebrew tools.
        PATH: [path.dirname(binary), ...searchPath()].join(path.delimiter),
      },
    };
    child = spawnBackground(binary, agent.args(prompt), options);
    onSpawn(child);
  }
  let conversation = null;
  try {
    return await new Promise((resolve, reject) => {
      let output = "",
        errors = "";
      const timer = setTimeout(() => child.kill("SIGTERM"), 20 * 60 * 1000);
      child.stdin.on("error", () => {});
      // On a server the script hands the prompt on, by the agent's own route.
      child.stdin.end(server || agent.input === "stdin" ? prompt : "");
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.length > 2e6) child.kill();
      });
      child.stderr.on("data", (chunk) => {
        errors = (errors + chunk).slice(-8000);
        if (server && !remotePid)
          remotePid = /voices-pid (\d+)/.exec(errors)?.[1];
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        // ssh ends with 255 when it is stopped, like when it can't connect.
        if (stopped) return reject(new Error("Cancelled."));
        if (server && code === 255)
          return reject(new Error(connectionProblem(server, errors)));
        if (server && code === 127)
          return reject(
            new Error(
              `${agent.name} wasn't found at ${binary} on ${serverLabel(server)}. Check the connection in Settings, or enter where it is there.`,
            ),
          );
        if (server && code === 97)
          return reject(
            new Error(
              `Voices couldn't make a temporary folder on ${serverLabel(server)}.`,
            ),
          );
        if (agent.parse && code !== null) {
          let parsed = null;
          try {
            parsed = agent.parse(output);
          } catch {}
          conversation = parsed?.conversation || null;
          if (parsed?.text) return resolve(parsed.text);
          if (parsed?.error) return reject(new Error(parsed.error));
        }
        const text = output.trim();
        if (code === 0 && text && !agent.parse) return resolve(text);
        reject(
          new Error(
            code === null
              ? "Cancelled."
              : errors
                  .split("\n")
                  .filter(
                    (line) =>
                      line.trim() &&
                      !line.startsWith("session_id:") &&
                      !line.startsWith("voices-pid ") &&
                      !line.startsWith("Warning: Permanently added"),
                  )
                  .slice(-3)
                  .join(" ")
                  .slice(-600) || `${agent.name} did not return anything.`,
          ),
        );
      });
    });
  } finally {
    if (!server) await fs.rm(promptFile, { force: true });
    if (conversation && agent.forget) {
      if (server)
        await runOnServer(
          server,
          commandScript(binary, agent.forget(conversation), agent.env),
        ).catch(() => {});
      else await forget(binary, agent.forget(conversation), options);
    }
  }
}
// Best effort, and never longer than 30 seconds: the note is already written.
function forget(binary, args, options) {
  return new Promise((resolve) => {
    try {
      const child = spawnBackground(binary, args, {
        ...options,
        stdio: "ignore",
      });
      const timer = setTimeout(() => child.kill("SIGTERM"), 30000);
      child.on("error", () => resolve());
      child.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
    } catch {
      resolve();
    }
  });
}
module.exports = {
  AGENTS,
  findAgent,
  agentPath,
  serverAgentPath,
  agentServer,
  listAgents,
  currentAgent,
  runAgent,
};
