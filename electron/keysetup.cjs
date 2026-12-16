// Signing in to an agent server with a password, once. Voices makes an SSH key of its own
// (kept in its app-data folder on this computer), signs in with the password through the
// ssh2 library, adds the key's public half to ~/.ssh/authorized_keys on the server, and from
// then on signs in with that key through the system's ssh like any other key. The password
// is used for that one connection and never saved. Before the password is sent, the server's
// identity is checked against ~/.ssh/known_hosts the way ssh does: a key that changed is
// refused, a new one is remembered.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { serverLabel, sshCommand, knownHostsFile } = require("./remote.cjs");

const KEY_NAME = "voices_ed25519";

function readKey(directory) {
  const file = path.join(directory, KEY_NAME);
  try {
    const publicKey = fs.readFileSync(`${file}.pub`, "utf8").trim();
    if (fs.existsSync(file) && publicKey.startsWith("ssh-ed25519 "))
      return { path: file, publicKey };
  } catch {}
  return null;
}
// One key per computer, reused for every server. Without a passphrase, like ssh's default
// keys: only this account can read it.
function ensureKey(directory) {
  const existing = readKey(directory);
  if (existing) return existing;
  const { utils } = require("ssh2");
  const pair = utils.generateKeyPairSync("ed25519", {
    comment: `voices@${os.hostname().split(".")[0] || "computer"}`,
  });
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, KEY_NAME);
  fs.writeFileSync(file, pair.private, { mode: 0o600 });
  fs.writeFileSync(`${file}.pub`, `${pair.public.trim()}\n`, { mode: 0o644 });
  return readKey(directory);
}

// How known_hosts names a server: "host", or "[host]:port" when the port isn't 22.
const hostPattern = (server) =>
  server.port && server.port !== 22 ? `[${server.host}]:${server.port}` : server.host;
// The key type inside an SSH public key blob ("ssh-ed25519", "ssh-rsa"…).
const keyType = (blob) => blob.subarray(4, 4 + blob.readUInt32BE(0)).toString();
function hostMatches(field, pattern) {
  if (field.startsWith("|1|")) {
    const [, , salt, hash] = field.split("|");
    if (!salt || !hash) return false;
    return (
      crypto.createHmac("sha1", Buffer.from(salt, "base64")).update(pattern).digest("base64") ===
      hash
    );
  }
  return field.split(",").includes(pattern);
}
function* entries(text, pattern) {
  for (const raw of String(text).split(/\r?\n/)) {
    const fields = raw.trim().split(/\s+/);
    if (!fields[0] || fields[0].startsWith("#")) continue;
    const marker = fields[0].startsWith("@") ? fields.shift() : null;
    const [hosts, type, key] = fields;
    if (hosts && type && key && hostMatches(hosts, pattern)) yield { marker, type, key };
  }
}
// The key types this computer already knows for the server (ssh then insists on one of them).
function knownTypes(text, pattern) {
  const types = new Set();
  for (const entry of entries(text, pattern)) if (!entry.marker) types.add(entry.type);
  return types;
}
// "known", "new", "changed" (another key of this type is known) or "revoked".
function knownHost(text, pattern, blob) {
  const type = keyType(blob),
    encoded = blob.toString("base64");
  let state = "new";
  for (const entry of entries(text, pattern)) {
    if (entry.marker === "@revoked") {
      if (entry.key === encoded) return "revoked";
      continue;
    }
    if (entry.marker || entry.type !== type) continue;
    if (entry.key === encoded) state = "known";
    else if (state !== "known") state = "changed";
  }
  return state;
}
function rememberHost(file, pattern, blob) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let before = "";
  try {
    before = fs.readFileSync(file, "utf8");
  } catch {}
  fs.appendFileSync(
    file,
    `${before && !before.endsWith("\n") ? "\n" : ""}${pattern} ${keyType(blob)} ${blob.toString("base64")}\n`,
    { mode: 0o600 },
  );
}
const ALGORITHMS = {
  "ssh-ed25519": ["ssh-ed25519"],
  "ssh-rsa": ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"],
  "ecdsa-sha2-nistp256": ["ecdsa-sha2-nistp256"],
  "ecdsa-sha2-nistp384": ["ecdsa-sha2-nistp384"],
  "ecdsa-sha2-nistp521": ["ecdsa-sha2-nistp521"],
};

// Adds the key (from stdin) to ~/.ssh/authorized_keys once, with the permissions sshd wants.
const INSTALL_SCRIPT = [
  "umask 077",
  'mkdir -p "$HOME/.ssh" || exit 1',
  'f="$HOME/.ssh/authorized_keys"',
  'touch "$f" && chmod 700 "$HOME/.ssh" && chmod 600 "$f" || exit 1',
  "k=$(cat)",
  'case "$k" in "ssh-ed25519 "*) ;; *) exit 1 ;; esac',
  'grep -qxF "$k" "$f" && exit 0',
  'if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then echo >> "$f"; fi',
  "printf '%s\\n' \"$k\" >> \"$f\"",
].join("\n");

function addKeyWithPassword(
  server,
  password,
  publicKey,
  { knownHosts = knownHostsFile(), timeout = 30000 } = {},
) {
  const { Client } = require("ssh2");
  const label = serverLabel(server),
    pattern = hostPattern(server);
  let text = "";
  try {
    text = fs.readFileSync(knownHosts, "utf8");
  } catch {}
  const serverHostKey = [...knownTypes(text, pattern)].flatMap((t) => ALGORITHMS[t] || []);
  return new Promise((resolve, reject) => {
    const connection = new Client();
    let hostKey = null,
      verdict = null,
      settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      connection.end();
      if (error) reject(error);
      else resolve();
    };
    const describe = (error) => {
      if (verdict === "changed" || verdict === "revoked")
        return `${label} doesn't have the identity this computer remembers for it, so Voices won't send the password there. If the server was reinstalled, remove its old entry from ~/.ssh/known_hosts and try again.`;
      if (error.level === "client-authentication")
        return `${label} didn't accept that user name and password. If the server only allows keys, add Voices’ key to it instead (Sign in with: SSH key).`;
      if (["ENOTFOUND", "EAI_AGAIN"].includes(error.code))
        return `Couldn't find ${server.host}. Check the server's name.`;
      if (
        ["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].includes(error.code) ||
        /Timed out while waiting for handshake/.test(error.message)
      )
        return `Couldn't reach ${label}. Check that the server is on and that SSH is open on port ${server.port || 22}.`;
      return `Couldn't sign in to ${label}: ${error.message}`;
    };
    // Servers that ask for the password as a question (keyboard-interactive) get it too.
    connection.on("keyboard-interactive", (_name, _instructions, _language, prompts, answer) =>
      answer(prompts.map(() => password)),
    );
    connection.on("ready", () => {
      if (verdict === "new") rememberHost(knownHosts, pattern, hostKey);
      connection.exec(sshCommand(INSTALL_SCRIPT), (error, stream) => {
        if (error)
          return finish(new Error(`Signed in to ${label}, but couldn't run a command there.`));
        let errors = "";
        // Read (and drop) its output: a stream nobody reads never reports that it ended.
        stream.on("data", () => {});
        stream.stderr.on("data", (chunk) => (errors = (errors + chunk).slice(-2000)));
        stream.on("close", (code) =>
          code === 0
            ? finish()
            : finish(
                new Error(
                  `Signed in to ${label}, but couldn't add the key to ~/.ssh/authorized_keys there${errors.trim() ? `: ${errors.trim().split("\n").pop()}` : "."}`,
                ),
              ),
        );
        stream.end(`${publicKey}\n`);
      });
    });
    connection.on("error", (error) => finish(new Error(describe(error))));
    connection.on("close", () => finish(new Error(`${label} closed the connection.`)));
    connection.connect({
      host: server.host,
      port: server.port || 22,
      username: server.user,
      password,
      tryKeyboard: true,
      readyTimeout: timeout,
      ...(serverHostKey.length ? { algorithms: { serverHostKey } } : {}),
      hostVerifier: (key) => {
        hostKey = key;
        verdict = knownHost(text, pattern, key);
        return verdict === "known" || verdict === "new";
      },
    });
  });
}

module.exports = {
  KEY_NAME,
  readKey,
  ensureKey,
  hostPattern,
  knownHost,
  knownTypes,
  rememberHost,
  INSTALL_SCRIPT,
  addKeyWithPassword,
};
