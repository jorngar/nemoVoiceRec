// Checks signing in to an agent server with a password, through the real app. A small SSH
// server written with ssh2 stands in for a VPS: it takes the password "correct horse" for
// "voices", or a key listed in its own ~/.ssh/authorized_keys, and runs commands in a home of
// its own. A wrong password is explained; the right one adds Voices' key (once) and from then
// on the system's ssh signs in with that key; the password is saved nowhere; and when the
// server's identity changes, the password is never sent. Run `npm run build` first.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ssh2 from "ssh2";

const { Server, utils } = ssh2;
const USER = "voices",
  PASSWORD = "correct horse";
const data = path.resolve(".runtime/ssh-password-smoke");
fs.rmSync(data, { recursive: true, force: true });
const home = path.join(data, "server-home");
fs.mkdirSync(path.join(home, ".local/bin"), { recursive: true });
fs.mkdirSync(path.join(data, "recordings"), { recursive: true });
fs.writeFileSync(
  path.join(home, ".local/bin/claude"),
  `#!/bin/sh\ncat > "${home}/claude-stdin"\nprintf '## Overview\\nWritten after a password sign-in.\\n'\n`,
  { mode: 0o755 },
);
fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ agent: "claude" }));
fs.writeFileSync(path.join(data, "recordings/smoke-1.wav"), Buffer.alloc(44));
fs.writeFileSync(
  path.join(data, "recordings/smoke-1.json"),
  JSON.stringify({
    id: "smoke-1",
    title: "Launch check-in",
    createdAt: new Date().toISOString(),
    duration: 30,
    peaks: Array(240).fill(0.02),
    favorite: false,
    deleted: false,
    transcribed: true,
    speakers: { speaker_1: "Speaker 1" },
    turns: [{ start: 0, end: 6, speaker: "speaker_1", text: "The build is ready for Friday." }],
  }),
);

const passwordsOffered = [];
function startServer(hostKey, port = 0) {
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on("authentication", (ctx) => {
      if (ctx.method === "password") {
        passwordsOffered.push(ctx.password);
        return ctx.username === USER && ctx.password === PASSWORD ? ctx.accept() : ctx.reject();
      }
      if (ctx.method === "publickey" && ctx.username === USER) {
        let allowed = [];
        try {
          allowed = fs.readFileSync(path.join(home, ".ssh/authorized_keys"), "utf8").split("\n").filter(Boolean).map((l) => utils.parseKey(l));
        } catch {}
        const key = allowed.find((k) => k.type === ctx.key.algo && k.getPublicSSH().equals(ctx.key.data));
        if (!key) return ctx.reject();
        if (!ctx.signature) return ctx.accept();
        return key.verify(ctx.blob, ctx.signature, ctx.hashAlgo) ? ctx.accept() : ctx.reject();
      }
      ctx.reject(["password", "publickey"]);
    });
    client.on("ready", () =>
      client.on("session", (accept) =>
        accept().on("exec", (accept, _reject, info) => {
          const stream = accept();
          const child = spawn("/bin/sh", ["-c", info.command], {
            cwd: home,
            env: { HOME: home, PATH: "/usr/bin:/bin", SHELL: "/bin/sh", USER },
          });
          stream.pipe(child.stdin);
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.on("close", (code) => {
            stream.exit(code ?? 1);
            stream.end();
          });
        }),
      ),
    );
    client.on("error", () => {});
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
let server = await startServer(utils.generateKeyPairSync("ed25519").private);
const port = server.address().port;
const knownHosts = path.join(data, "known_hosts");

// --packaged runs the built Mac app instead (release/mac-arm64), to check ssh2 inside it.
const packaged = process.argv.includes("--packaged");
const app = await electron.launch({
  ...(packaged
    ? { executablePath: path.resolve("release/mac-arm64/Voices.app/Contents/MacOS/Voices") }
    : { args: [".", "--production"] }),
  env: { ...process.env, VOICES_DATA_DIR: data, VOICES_KNOWN_HOSTS: knownHosts },
  timeout: 30000,
});
try {
  const win = await app.firstWindow();
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  await win.getByRole("heading", { name: "Launch check-in" }).waitFor();
  await win.getByRole("button", { name: /^Settings/ }).first().click();
  const settings = win.getByRole("dialog", { name: "Settings" });
  await settings.getByLabel("Where agents run").selectOption("server");
  const form = settings.getByRole("form", { name: "Agent server" });
  assert.equal(await form.getByLabel("Sign in with").inputValue(), "password");
  await form.getByLabel("Server", { exact: true }).fill("127.0.0.1");
  await form.getByLabel("Port", { exact: true }).fill(String(port));
  await form.getByLabel("User", { exact: true }).fill(USER);
  await form.getByLabel("Password", { exact: true }).fill("wrong");
  await form.getByRole("button", { name: "Sign in and add key" }).click();
  const alert = form.getByRole("alert");
  await alert.waitFor({ timeout: 30000 });
  assert.match(await alert.textContent(), /didn't accept that user name and password/);
  assert.ok(!fs.existsSync(knownHosts), "nothing remembered after a failed sign-in");
  console.log("wrong password:", await alert.textContent());

  await form.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await settings.screenshot({ path: path.join(data, "password-form.png") });
  await form.getByRole("button", { name: "Sign in and add key" }).click();
  const status = form.getByRole("status");
  await form.locator("[role=status], [role=alert]").first().waitFor({ timeout: 45000 });
  if (await form.getByRole("alert").count())
    throw new Error(`sign-in failed: ${await form.getByRole("alert").textContent()}`);
  const text = await status.textContent();
  assert.match(text, /the password wasn’t saved/);
  assert.match(text, new RegExp(`Connected to voices@127\\.0\\.0\\.1:${port} \\(.+\\)\\. Found Claude Code\\.`));
  console.log("signed in:", text);
  assert.equal(await form.getByLabel("Sign in with").inputValue(), "key");
  await form.getByText("Key: Voices’ own key").waitFor();
  await settings.screenshot({ path: path.join(data, "key-form.png") });

  const voicesKey = fs.readFileSync(path.join(data, "ssh/voices_ed25519.pub"), "utf8").trim();
  const authorized = () => fs.readFileSync(path.join(home, ".ssh/authorized_keys"), "utf8");
  assert.equal(authorized(), `${voicesKey}\n`);
  assert.equal(spawnSync("ssh-keygen", ["-F", `[127.0.0.1]:${port}`, "-f", knownHosts]).status, 0);
  // The password is in no file Voices wrote.
  const leaks = spawnSync("grep", ["-rlF", PASSWORD, data]).stdout.toString().trim();
  assert.equal(leaks, "", `password found in: ${leaks}`);
  await win.getByRole("button", { name: "Close settings" }).click();

  // From now on the system's ssh signs in with Voices' key.
  const before = passwordsOffered.length;
  const item = await win.evaluate(() => window.voices.summarize("smoke-1", "summary"));
  assert.match(item.summary.text, /Written after a password sign-in/);
  assert.match(fs.readFileSync(path.join(home, "claude-stdin"), "utf8"), /The build is ready for Friday/);
  assert.equal(passwordsOffered.length, before, "no password was used for the summary");
  console.log("summary written with Voices' key, no password");

  // Signing in again doesn't add the key twice.
  await win.evaluate((p) => window.voices.setupServerWithPassword({ host: "127.0.0.1", user: "voices", port: String(p), password: "correct horse" }), port);
  assert.equal(authorized(), `${voicesKey}\n`);

  // The server's identity changes: the password must not be sent.
  await new Promise((resolve) => server.close(resolve));
  server = await startServer(utils.generateKeyPairSync("ed25519").private, port);
  const offered = passwordsOffered.length;
  const refused = await win.evaluate((p) =>
    window.voices.setupServerWithPassword({ host: "127.0.0.1", user: "voices", port: String(p), password: "correct horse" }).then(() => "", (e) => e.message),
    port,
  );
  assert.match(refused, /doesn't have the identity this computer remembers/);
  assert.equal(passwordsOffered.length, offered, "the password never reached the changed server");
  const keyRun = await win.evaluate(() => window.voices.summarize("smoke-1", "summary").then(() => "", (e) => e.message));
  assert.match(keyRun, /doesn't have the identity this computer remembers/);
  console.log("changed server: password withheld and ssh refused too");
  assert.deepEqual(errors, []);
} finally {
  await app.close();
  server.close();
}
console.log("ssh password smoke: ok");
