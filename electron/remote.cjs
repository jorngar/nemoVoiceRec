// Agents on a server. Many people run their agents on a VPS rather than on this computer, so
// Voices can reach them through this computer's own OpenSSH client (built into macOS and
// Windows 10/11): the user's keys, SSH agent and ~/.ssh/config are what is used, and Voices
// stores no password or key. The agent gets the same restricted command line as on this
// computer and runs in a temporary folder on the server, found the way an interactive login
// would find it. The transcript travels over the connection's input, never on a command
// line. The server's shell must be POSIX-like (sh, bash, zsh or dash).
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// Marks where the prompt goes in an agent's arguments; it is never sent as such.
const PROMPT = "\u0000prompt\u0000";
// Linux refuses a single argument over 128 KB, so prompts that travel as one stay below it.
const REMOTE_ARGUMENT_LIMIT = 120000;
const NO_SSH =
  "This computer has no SSH client. On Windows, add “OpenSSH Client” in Settings → System → Optional features.";

// Server details as entered in Settings. The host may also be a Host name from ~/.ssh/config.
// Nothing may start with "-", so no value can turn into an option for ssh.
function cleanServer(input) {
  let host = String(input?.host || "").trim(),
    user = String(input?.user || "").trim();
  const at = host.lastIndexOf("@");
  if (at > 0 && !user) {
    user = host.slice(0, at);
    host = host.slice(at + 1);
  }
  host = host.replace(/^\[(.*)\]$/, "$1");
  if (!/^[A-Za-z0-9_.:%-]{1,253}$/.test(host) || host.startsWith("-"))
    throw new Error(
      "Enter the server's name or address, such as my-vps or 203.0.113.5.",
    );
  if (user && (!/^[A-Za-z0-9_.-]{1,64}$/.test(user) || user.startsWith("-")))
    throw new Error("That user name isn't valid.");
  const port =
    input?.port === "" || input?.port == null ? 22 : Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("The port is a number from 1 to 65535.");
  const identityFile = String(input?.identityFile || "").trim();
  if (identityFile && !path.isAbsolute(identityFile))
    throw new Error("Choose the key file again.");
  return {
    host,
    ...(user ? { user } : {}),
    ...(port !== 22 ? { port } : {}),
    ...(identityFile ? { identityFile } : {}),
  };
}
const serverLabel = (server) =>
  `${server.user ? `${server.user}@` : ""}${server.host}${server.port ? `:${server.port}` : ""}`;

// VOICES_SSH points at another client (the smoke test uses it to keep its own known_hosts).
function sshProgram(exists = fs.existsSync) {
  if (process.env.VOICES_SSH) return process.env.VOICES_SSH;
  const fromPath = (name) =>
    (process.env.PATH || "")
      .split(path.delimiter)
      .filter(Boolean)
      .map((dir) => path.join(dir, name));
  const candidates =
    process.platform === "win32"
      ? [
          path.join(
            process.env.SystemRoot || "C:\\Windows",
            "System32",
            "OpenSSH",
            "ssh.exe",
          ),
          ...fromPath("ssh.exe"),
        ]
      : ["/usr/bin/ssh", "/usr/local/bin/ssh", "/opt/homebrew/bin/ssh", ...fromPath("ssh")];
  return candidates.find((candidate) => exists(candidate)) || null;
}

// ~/.ssh/known_hosts, unless VOICES_KNOWN_HOSTS names another file (the smoke tests do).
const knownHostsFile = () =>
  process.env.VOICES_KNOWN_HOSTS ||
  path.join(require("node:os").homedir(), ".ssh", "known_hosts");
// Never asks for anything (no terminal to ask in); trusts a new server's key on first
// connection and refuses if it changes later.
function sshArgs(server, command) {
  return [
    "-T",
    ...(process.env.VOICES_KNOWN_HOSTS
      ? ["-o", `UserKnownHostsFile=${process.env.VOICES_KNOWN_HOSTS}`]
      : []),
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=4",
    ...(server.port ? ["-p", String(server.port)] : []),
    ...(server.user ? ["-l", server.user] : []),
    ...(server.identityFile
      ? ["-i", server.identityFile, "-o", "IdentitiesOnly=yes"]
      : []),
    "--",
    server.host,
    command,
  ];
}

// One word for a POSIX shell, whatever it contains.
const quote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
// The script runs in sh, whatever the account's own shell is.
const sshCommand = (script) => `sh -c ${quote(script)}`;
// "~/" means the home folder on the server.
const word = (value) =>
  value === "~"
    ? '"$HOME"'
    : value.startsWith("~/")
      ? `"$HOME"/${quote(value.slice(2))}`
      : quote(value);

// The PATH a terminal on the server would have (login and interactive, so tools added in
// .profile, .bashrc or .zshrc are found); `timeout` keeps a slow profile from holding up.
const LOGIN_PATH = [
  'if command -v timeout >/dev/null 2>&1; then t="timeout 15"; else t=; fi',
  `lp=$($t "\${SHELL:-/bin/sh}" -ilc 'echo "VOICES_PATH=$PATH"' </dev/null 2>/dev/null | sed -n 's/^VOICES_PATH=//p' | tail -n 1)`,
];
function pathLine(binary) {
  const slash = binary.lastIndexOf("/");
  const dir = slash < 0 ? null : binary.slice(0, slash) || "/";
  // The program's own folder first: launchers often need the node or python beside them.
  return `PATH=${dir ? `${word(dir)}:` : ""}\${lp:+$lp:}$PATH`;
}

// Runs one agent in a temporary folder that is removed afterwards. The script's process
// number goes to stderr first, so a cancel can stop it (and with it the agent) on the server.
// The prompt arrives on stdin and goes to the agent's stdin, to prompt.txt, or (for agents
// that only take it on the command line) into the argument marked with PROMPT.
// Environment variables for the agent (names checked, values quoted).
const exportLines = (env = {}) =>
  Object.entries(env).flatMap(([name, value]) =>
    /^[A-Z_][A-Z0-9_]*$/.test(name) ? [`${name}=${quote(value)}`, `export ${name}`] : [],
  );
function agentScript(binary, args, input, env = {}) {
  const argument = (arg) => arg.split(PROMPT).map(quote).join('"$p"');
  const command = [word(binary), ...args.map(argument)].join(" ");
  return [
    ...LOGIN_PATH,
    pathLine(binary),
    "NO_COLOR=1",
    "export PATH NO_COLOR",
    ...exportLines(env),
    "d=$(mktemp -d 2>/dev/null || mktemp -d -t voices) || exit 97",
    `trap 'cd /; rm -rf "$d"' EXIT`,
    `trap 'kill "$pid" 2>/dev/null; exit 143' HUP INT TERM`,
    'cd "$d" || exit 97',
    'echo "voices-pid $$" >&2',
    ...(input === "stdin"
      ? ["exec 3<&0", `${command} <&3 3<&- & pid=$!`, "exec 3<&-"]
      : [
          input === "file" ? "cat > prompt.txt || exit 97" : "p=$(cat) || exit 97",
          `${command} </dev/null & pid=$!`,
        ]),
    'wait "$pid"',
  ].join("\n");
}

// Runs a follow-up command of the agent (such as deleting its saved conversation).
function commandScript(binary, args, env = {}) {
  return [
    ...LOGIN_PATH,
    pathLine(binary),
    "export PATH",
    ...exportLines(env),
    "cd /tmp 2>/dev/null || cd /",
    `${[word(binary), ...args.map(quote)].join(" ")} </dev/null`,
  ].join("\n");
}

// Where each command is on the server: on the login PATH, else in the usual install folders
// (later ones win, so ~/.local/bin beats the newest nvm Node, which beats the others).
function checkScript(commands) {
  const dirs = [
    '"$HOME"/.nvm/versions/node/*/bin',
    "/opt/homebrew/bin",
    "/usr/local/bin",
    '"$HOME"/.volta/bin',
    '"$HOME"/.cargo/bin',
    '"$HOME"/.bun/bin',
    '"$HOME"/.npm-global/bin',
    '"$HOME"/.local/bin',
  ];
  return [
    ...LOGIN_PATH,
    "PATH=${lp:+$lp:}$PATH",
    'echo "voices-system $(uname -sm 2>/dev/null)"',
    `for c in ${commands.map(quote).join(" ")}; do`,
    '  p=$(command -v "$c" 2>/dev/null)',
    '  case "$p" in /*) ;; *) p= ;; esac',
    '  if [ -z "$p" ]; then',
    `    for f in ${dirs.map((dir) => `${dir}/"$c"`).join(" ")}; do`,
    '      [ -x "$f" ] && p=$f',
    "    done",
    "  fi",
    '  echo "voices-agent $c $p"',
    "done",
  ].join("\n");
}
// { id: [commands] } → { system, found: { id: path or null } }
function parseCheck(output, commandsById) {
  const where = {};
  let system = "";
  for (const line of String(output).split(/\r?\n/)) {
    if (line.startsWith("voices-system ")) system = line.slice(14).trim();
    const match = /^voices-agent (\S+) ?(.*)$/.exec(line);
    if (match && match[2].trim()) where[match[1]] = match[2].trim();
  }
  const found = {};
  for (const [id, commands] of Object.entries(commandsById))
    found[id] = commands.map((c) => where[c]).find(Boolean) || null;
  return { system, found };
}

// What went wrong, in words, when ssh itself failed (exit code 255).
function connectionProblem(server, stderr) {
  const label = serverLabel(server);
  const lines = String(stderr)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line && !line.startsWith("voices-pid ") && !/^Warning: Permanently added/.test(line),
    );
  const text = lines.join(" ");
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/.test(text))
    return `${label} doesn't have the identity this computer remembers for it, so Voices won't send anything there. If the server was reinstalled, remove its old entry from ~/.ssh/known_hosts and check again.`;
  if (/Permission denied/.test(text))
    return `${label} refused the key. Add your public key to ~/.ssh/authorized_keys on the server, or choose the right key file. Voices can't type passwords, so a key with a passphrase has to be loaded in your SSH agent.`;
  if (/Could not resolve hostname|nodename nor servname|Name or service not known/.test(text))
    return `Couldn't find ${server.host}. Check the server's name.`;
  if (/Connection refused|timed out|No route to host|Network is unreachable/.test(text))
    return `Couldn't reach ${label}. Check that the server is on and that SSH is open on port ${server.port || 22}.`;
  return `Couldn't connect to ${label}: ${lines.slice(-2).join(" ").slice(0, 300) || "SSH stopped without saying why."}`;
}

// Starts a script on the server; stdin, stdout and stderr are the remote script's.
function startOnServer(server, script) {
  const ssh = sshProgram();
  if (!ssh) throw new Error(NO_SSH);
  return spawn(ssh, sshArgs(server, sshCommand(script)), { windowsHide: true });
}
function runOnServer(server, script, { input = "", timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = startOnServer(server, script);
    } catch (error) {
      return reject(error);
    }
    let stdout = "",
      stderr = "";
    const timer = setTimeout(() => child.kill(), timeout);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-8000)));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
async function checkServer(server, commandsById) {
  const commands = [...new Set(Object.values(commandsById).flat())];
  const { code, stdout, stderr } = await runOnServer(server, checkScript(commands), {
    timeout: 45000,
  });
  if (code === 255) throw new Error(connectionProblem(server, stderr));
  if (code !== 0)
    throw new Error(
      code === null
        ? `${serverLabel(server)} took too long to answer.`
        : `${serverLabel(server)} couldn't run the check: ${stderr.trim().split("\n").slice(-1)[0] || `exit code ${code}`}`,
    );
  return parseCheck(stdout, commandsById);
}
// Stops a running agent script; best effort.
function stopOnServer(server, pid) {
  if (!/^\d+$/.test(String(pid))) return Promise.resolve();
  return runOnServer(server, `kill -TERM ${pid} 2>/dev/null; true`, {
    timeout: 15000,
  }).catch(() => {});
}

module.exports = {
  PROMPT,
  REMOTE_ARGUMENT_LIMIT,
  NO_SSH,
  cleanServer,
  serverLabel,
  sshProgram,
  knownHostsFile,
  sshArgs,
  sshCommand,
  quote,
  agentScript,
  commandScript,
  checkScript,
  parseCheck,
  connectionProblem,
  startOnServer,
  runOnServer,
  checkServer,
  stopOnServer,
};
