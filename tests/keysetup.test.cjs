const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { utils } = require("ssh2");
const keys = require("../electron/keysetup.cjs");
const { sshCommand } = require("../electron/remote.cjs");

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices-keys-"));
const blobOf = (publicKey) => utils.parseKey(publicKey).getPublicSSH();
const newKey = () => utils.generateKeyPairSync("ed25519").public;
const shells = ["sh", "bash", "zsh", "dash"].filter(
  (shell) => spawnSync("sh", ["-c", `command -v ${shell}`]).status === 0,
);

test("Voices makes one key, in OpenSSH's format, readable only by this account", () => {
  const dir = path.join(temp(), "ssh");
  const key = keys.ensureKey(dir);
  assert.match(key.publicKey, /^ssh-ed25519 AAAA\S+ voices@/);
  assert.equal(fs.statSync(key.path).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  // OpenSSH itself derives the same public key from the private one.
  const derived = spawnSync("ssh-keygen", ["-y", "-f", key.path]).stdout.toString().trim();
  assert.equal(derived.split(" ").slice(0, 2).join(" "), key.publicKey.split(" ").slice(0, 2).join(" "));
  assert.deepEqual(keys.ensureKey(dir), key, "the same key next time");
  assert.equal(keys.readKey(temp()), null);
});

test("server identities are checked like ssh does, hashed entries and ports included", () => {
  const server = newKey(),
    other = newKey();
  const blob = blobOf(server);
  const line = (pattern, publicKey) => `${pattern} ${publicKey.split(" ").slice(0, 2).join(" ")}`;
  assert.equal(keys.knownHost("", "vps", blob), "new");
  assert.equal(keys.knownHost(line("vps", server), "vps", blob), "known");
  assert.equal(keys.knownHost(line("other,vps", server), "vps", blob), "known");
  assert.equal(keys.knownHost(line("vps", other), "vps", blob), "changed");
  assert.equal(keys.knownHost(`${line("vps", other)}\n${line("vps", server)}`, "vps", blob), "known");
  assert.equal(keys.knownHost(line("vps", server), "[vps]:2222", blob), "new");
  assert.equal(keys.knownHost(`@revoked ${line("vps", server)}`, "vps", blob), "revoked");
  const rsa = "vps ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ";
  assert.equal(keys.knownHost(rsa, "vps", blob), "new");
  assert.deepEqual([...keys.knownTypes(rsa, "vps")], ["ssh-rsa"]);
  const salt = crypto.randomBytes(20);
  const hashed = `|1|${salt.toString("base64")}|${crypto.createHmac("sha1", salt).update("[vps]:2222").digest("base64")}`;
  assert.equal(keys.knownHost(line(hashed, other), "[vps]:2222", blob), "changed");
  assert.equal(keys.hostPattern({ host: "vps" }), "vps");
  assert.equal(keys.hostPattern({ host: "vps", port: 2222 }), "[vps]:2222");
});

test("a remembered server is a line ssh-keygen finds", () => {
  const file = path.join(temp(), ".ssh", "known_hosts");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "earlier ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA"); // no newline at the end
  const server = newKey();
  keys.rememberHost(file, "[127.0.0.1]:2222", blobOf(server));
  const text = fs.readFileSync(file, "utf8");
  assert.equal(keys.knownHost(text, "[127.0.0.1]:2222", blobOf(server)), "known");
  assert.equal(text.split("\n").length, 3);
  const found = spawnSync("ssh-keygen", ["-F", "[127.0.0.1]:2222", "-f", file]);
  assert.equal(found.status, 0);
  assert.match(found.stdout.toString(), new RegExp(server.split(" ")[1].slice(0, 30).replace(/[+/]/g, "\\$&")));
});

test("the key goes into authorized_keys once, with the permissions sshd wants", () => {
  const publicKey = keys.ensureKey(path.join(temp(), "ssh")).publicKey;
  for (const shell of shells) {
    const home = temp();
    const install = (input) =>
      spawnSync(shell, ["-c", sshCommand(keys.INSTALL_SCRIPT)], {
        input,
        env: { HOME: home, PATH: "/usr/bin:/bin" },
      });
    fs.mkdirSync(path.join(home, ".ssh"), { mode: 0o755 });
    fs.writeFileSync(path.join(home, ".ssh", "authorized_keys"), "ssh-ed25519 AAAAexisting someone", { mode: 0o644 });
    assert.equal(install(`${publicKey}\n`).status, 0, shell);
    assert.equal(install(`${publicKey}\n`).status, 0, shell);
    const lines = fs.readFileSync(path.join(home, ".ssh", "authorized_keys"), "utf8").split("\n");
    assert.deepEqual(lines, ["ssh-ed25519 AAAAexisting someone", publicKey, ""], shell);
    assert.equal(fs.statSync(path.join(home, ".ssh")).mode & 0o777, 0o700, shell);
    assert.equal(fs.statSync(path.join(home, ".ssh", "authorized_keys")).mode & 0o777, 0o600, shell);
    assert.equal(install("rm -rf ~\n").status, 1, `${shell}: only an ed25519 key is accepted`);
    const fresh = temp();
    assert.equal(
      spawnSync(shell, ["-c", sshCommand(keys.INSTALL_SCRIPT)], { input: publicKey, env: { HOME: fresh, PATH: "/usr/bin:/bin" } }).status,
      0,
    );
    assert.equal(fs.readFileSync(path.join(fresh, ".ssh", "authorized_keys"), "utf8"), `${publicKey}\n`);
  }
});
