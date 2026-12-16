// Checks agents on a server end to end. A private sshd on 127.0.0.1 (this computer, this
// user, keys of its own) stands in for a VPS, and stand-in agents there record what they are
// given. Through the real app: set the server up in Settings (the usual keys are refused, the
// chosen key works), check it, point Claude Code at a stand-in, write a summary; write minutes
// with a Hermes stand-in (prompt as a file); a missing program is explained; a slow agent is
// cancelled and must stop on the server too. Needs /usr/sbin/sshd; run `npm run build` first.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

if (!fs.existsSync("/usr/sbin/sshd")) {
  console.log("ssh smoke: skipped (no /usr/sbin/sshd)");
  process.exit(0);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const data = path.resolve(".runtime/ssh-smoke");
fs.rmSync(data, { recursive: true, force: true });
const keys = path.join(data, "keys"),
  server = path.join(data, "server");
fs.mkdirSync(keys, { recursive: true, mode: 0o700 });
fs.mkdirSync(server, { recursive: true });
fs.mkdirSync(path.join(data, "recordings"), { recursive: true });
const keygen = (file) =>
  assert.equal(
    spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "voices-smoke", "-f", file]).status,
    0,
  );
keygen(path.join(keys, "host"));
keygen(path.join(keys, "client"));
fs.copyFileSync(path.join(keys, "client.pub"), path.join(keys, "authorized_keys"));
const port = await new Promise((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
fs.writeFileSync(
  path.join(keys, "sshd_config"),
  [
    `Port ${port}`,
    "ListenAddress 127.0.0.1",
    `HostKey ${path.join(keys, "host")}`,
    `PidFile ${path.join(keys, "sshd.pid")}`,
    `AuthorizedKeysFile ${path.join(keys, "authorized_keys")}`,
    "PasswordAuthentication no",
    "KbdInteractiveAuthentication no",
    "PubkeyAuthentication yes",
    "UsePAM no",
    "StrictModes no",
    `AllowUsers ${os.userInfo().username}`,
    "",
  ].join("\n"),
);
const sshd = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", path.join(keys, "sshd_config")], {
  stdio: ["ignore", "ignore", "pipe"],
});
let sshdLog = "";
sshd.stderr.on("data", (c) => (sshdLog += c));
for (let i = 0; i < 50; i++) {
  const open = await new Promise((resolve) =>
    net.connect(port, "127.0.0.1").on("connect", function () {
      this.destroy();
      resolve(true);
    }).on("error", () => resolve(false)),
  );
  if (open) break;
  await sleep(100);
}
// Its own known_hosts, so the user's own file is never touched.
const ssh = path.join(data, "ssh");
fs.writeFileSync(
  ssh,
  `#!/bin/sh\nexec /usr/bin/ssh -o UserKnownHostsFile=${path.join(keys, "known_hosts")} "$@"\n`,
  { mode: 0o755 },
);
// Stand-in agents "on the server", writing what they got next to themselves.
const agent = (name, body) =>
  fs.writeFileSync(path.join(server, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
agent("claude", `cat > "${server}/claude-stdin"; pwd > "${server}/claude-cwd"; printf '## Overview\\nWritten on the server.\\n'`);
agent("hermes", `cp prompt.txt "${server}/hermes-prompt"; printf '%s ' "$@" > "${server}/hermes-args"; printf '## Minutes\\nWritten by Hermes on the server.\\n'`);
agent("codex", `echo $$ > "${server}/codex-pid"; cat > /dev/null; exec sleep 60`);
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
    speakers: { speaker_1: "Speaker 1", speaker_2: "Speaker 2" },
    turns: [
      { start: 0, end: 6, speaker: "speaker_2", text: "Morning, this is Ben from sales. It's \"done\" $(id)." },
      { start: 6, end: 14, speaker: "speaker_1", text: "Sure, thanks Ben. The build is ready." },
    ],
  }),
);

const app = await electron.launch({
  args: [".", "--production"],
  env: { ...process.env, VOICES_DATA_DIR: data, VOICES_SSH: ssh },
  timeout: 30000,
});
try {
  const win = await app.firstWindow();
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  // The key chooser is a native dialog: it answers with the smoke key.
  await app.evaluate(({ dialog }, key) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [key] });
  }, path.join(keys, "client"));
  await win.getByRole("heading", { name: "Launch check-in" }).waitFor();
  await win.getByRole("button", { name: /^Settings/ }).first().click();
  const settings = win.getByRole("dialog", { name: "Settings" });
  await settings.getByLabel("Where agents run").selectOption("server");
  const form = settings.getByRole("form", { name: "Agent server" });
  await form.getByLabel("Sign in with").selectOption("key");
  await form.getByLabel("Server", { exact: true }).fill("127.0.0.1");
  await form.getByLabel("Port", { exact: true }).fill(String(port));
  await form.getByRole("button", { name: "Save and check" }).click();
  const refused = form.getByRole("alert");
  await refused.waitFor({ timeout: 45000 });
  assert.match(await refused.textContent(), /refused the key/);
  console.log("usual keys refused, explained:", (await refused.textContent()).slice(0, 90) + "…");
  await form.getByRole("button", { name: "Choose key…" }).click();
  await form.getByText(path.join(keys, "client")).waitFor();
  await form.getByRole("button", { name: "Save and check" }).click();
  const status = form.getByRole("status");
  await status.waitFor({ timeout: 45000 });
  assert.match(await status.textContent(), new RegExp(`Connected to 127\\.0\\.0\\.1:${port} \\(`));
  console.log("checked:", await status.textContent());
  assert.match(fs.readFileSync(path.join(keys, "known_hosts"), "utf8"), new RegExp(`\\[127\\.0\\.0\\.1\\]:${port}`));
  await settings.getByLabel("Agent for summaries and notes").selectOption("claude");
  const where = settings.getByLabel("Where Claude Code is on the server");
  await where.fill(path.join(server, "claude"));
  await where.press("Enter");
  await settings.getByText("Voices uses this path.").waitFor();
  await settings.screenshot({ path: path.join(data, "settings.png") });
  await win.getByRole("button", { name: "Close settings" }).click();

  // A summary written on the server.
  let item = await win.evaluate(() => window.voices.summarize("smoke-1", "summary"));
  assert.match(item.summary.text, /Written on the server/);
  const stdin = fs.readFileSync(path.join(server, "claude-stdin"), "utf8");
  assert.match(stdin, /Morning, this is Ben from sales\. It's "done" \$\(id\)\./);
  const cwd = fs.readFileSync(path.join(server, "claude-cwd"), "utf8").trim();
  assert.ok(!fs.existsSync(cwd), "the working folder on the server was removed");
  await win.getByRole("button", { name: /^Summary/ }).click();
  await win.getByText(`over SSH to 127.0.0.1:${port}`, { exact: false }).waitFor();
  await win.locator(".summary-panel").screenshot({ path: path.join(data, "summary.png") });
  console.log("summary written on the server from the prompt on stdin; its folder is gone");

  // Hermes takes the prompt as a file.
  await win.evaluate(() => window.voices.setAgent("hermes"));
  await win.evaluate((p) => window.voices.setServerAgentPath("hermes", p), path.join(server, "hermes"));
  item = await win.evaluate(() => window.voices.summarize("smoke-1", "minutes"));
  assert.match(item.notes.minutes.text, /Hermes on the server/);
  assert.match(fs.readFileSync(path.join(server, "hermes-prompt"), "utf8"), /The build is ready/);
  assert.match(fs.readFileSync(path.join(server, "hermes-args"), "utf8"), /--query-file prompt\.txt/);
  console.log("minutes written by Hermes from prompt.txt on the server");

  // A program that isn't there.
  await win.evaluate(() => window.voices.setServerAgentPath("hermes", "/nonexistent/hermes"));
  const missing = await win.evaluate(() =>
    window.voices.summarize("smoke-1", "summary").then(() => "", (e) => e.message),
  );
  assert.match(missing, new RegExp(`wasn't found at /nonexistent/hermes on 127\\.0\\.0\\.1:${port}`));
  console.log("missing program:", missing.replace(/^.*?: (Error: )?/, ""));

  // Cancelling stops the agent on the server.
  await win.evaluate(() => window.voices.setAgent("codex"));
  await win.evaluate((p) => window.voices.setServerAgentPath("codex", p), path.join(server, "codex"));
  const pending = win.evaluate(() =>
    window.voices.summarize("smoke-1", "actions").then(() => "done", (e) => e.message),
  );
  const pidFile = path.join(server, "codex-pid");
  for (let i = 0; i < 150 && !fs.existsSync(pidFile); i++) await sleep(100);
  await sleep(500);
  const agentPid = Number(fs.readFileSync(pidFile, "utf8"));
  await win.evaluate(() => window.voices.cancelSummary());
  assert.match(await pending, /Cancelled/);
  let gone = false;
  for (let i = 0; i < 80 && !gone; i++) {
    try {
      process.kill(agentPid, 0);
      await sleep(100);
    } catch {
      gone = true;
    }
  }
  assert.ok(gone, "the agent stopped on the server");
  console.log("cancelled: the agent on the server stopped too");
  assert.deepEqual(errors, []);
} finally {
  await app.close();
  sshd.kill();
}
console.log("ssh smoke: ok");
