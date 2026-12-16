const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const remote = require("../electron/remote.cjs");
const { AGENTS, listAgents, currentAgent } = require("../electron/agents.cjs");

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices-remote-"));
const shells = ["sh", "bash", "zsh", "dash"].filter(
  (shell) => spawnSync("sh", ["-c", `command -v ${shell}`]).status === 0,
);
// Runs a script the way sshd does: the account's shell gets the whole command line.
function onServer(script, { input = "", home, env = {}, shell = "sh" } = {}) {
  const child = spawn(shell, ["-c", remote.sshCommand(script)], {
    env: { PATH: "/usr/bin:/bin", HOME: home, SHELL: "/bin/sh", ...env },
  });
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (c) => (stdout += c));
  child.stderr.on("data", (c) => (stderr += c));
  child.stdin.end(input);
  const done = new Promise((resolve) =>
    child.on("close", (code) => resolve({ code, stdout, stderr })),
  );
  return { child, done, stderr: () => stderr };
}
// A stand-in agent that records what it was given.
function fakeAgent(dir, body) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "agent");
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}
const RECORD = `printf '%s\\0' "$@" > "$OUT/args"
cat > "$OUT/stdin"
pwd > "$OUT/cwd"
[ -f prompt.txt ] && cp prompt.txt "$OUT/file"
exit \${FAKE_EXIT:-0}`;
const PROMPT_TEXT =
  "Speaker 1: it's \"fine\" $HOME `id` $(id) \\ back\nline 2 [x] ✓ 'quoted'";

test("server details are checked, and nothing can become an ssh option", () => {
  assert.deepEqual(remote.cleanServer({ host: "me@my-vps" }), { host: "my-vps", user: "me" });
  assert.deepEqual(remote.cleanServer({ host: "203.0.113.5", port: "22" }), { host: "203.0.113.5" });
  assert.deepEqual(remote.cleanServer({ host: "vps", port: "2222", user: "ubuntu" }), {
    host: "vps",
    user: "ubuntu",
    port: 2222,
  });
  assert.equal(remote.cleanServer({ host: "[2001:db8::1]" }).host, "2001:db8::1");
  for (const host of ["-oProxyCommand=touch /tmp/x", "vps;rm -rf ~", "my vps", "", "a$(id)"])
    assert.throws(() => remote.cleanServer({ host }), /server's name/);
  assert.throws(() => remote.cleanServer({ host: "vps", user: "-x" }), /user name/);
  assert.throws(() => remote.cleanServer({ host: "vps", port: "70000" }), /port/);
  assert.throws(() => remote.cleanServer({ host: "vps", identityFile: "id_ed25519" }), /key file/);
});

test("ssh never prompts, trusts a key once, and the host comes after --", () => {
  const args = remote.sshArgs(
    { host: "vps", user: "me", port: 2222, identityFile: "/k/id" },
    "CMD",
  );
  assert.deepEqual(args.slice(-3), ["--", "vps", "CMD"]);
  for (const option of ["BatchMode=yes", "StrictHostKeyChecking=accept-new", "IdentitiesOnly=yes"])
    assert.ok(args.includes(option), option);
  assert.deepEqual(args.slice(args.indexOf("-p"), args.indexOf("-p") + 2), ["-p", "2222"]);
  assert.deepEqual(args.slice(args.indexOf("-l"), args.indexOf("-l") + 2), ["-l", "me"]);
  const plain = remote.sshArgs({ host: "vps" }, "CMD");
  assert.ok(!plain.includes("-p") && !plain.includes("-l") && !plain.includes("-i"));
});

test("any value survives the server's shell as one word", () => {
  const values = ["plain", "it's", 'a "b" $HOME `id` $(id)', "new\nline", "ünïcødé ✓", "", "'", "back\\slash", "-n"];
  for (const shell of shells) {
    const result = spawnSync(shell, [
      "-c",
      remote.sshCommand(`printf '%s\\0' ${values.map(remote.quote).join(" ")}`),
    ]);
    assert.equal(result.status, 0, shell);
    assert.deepEqual(result.stdout.toString().split("\0").slice(0, -1), values, shell);
  }
});

test("each agent gets the exact prompt by its own route, in a folder removed afterwards", async () => {
  for (const shell of shells)
    for (const id of ["claude", "hermes", "deepseek"]) {
      const home = temp(),
        out = temp();
      const agent = fakeAgent(path.join(home, "bin"), RECORD);
      const run = onServer(
        remote.agentScript(agent, AGENTS[id].args(remote.PROMPT), AGENTS[id].input),
        { input: PROMPT_TEXT, home, shell, env: { OUT: out } },
      );
      const { code, stderr } = await run.done;
      assert.equal(code, 0, `${shell} ${id}: ${stderr}`);
      assert.match(stderr, /^voices-pid \d+$/m);
      const args = fs.readFileSync(path.join(out, "args"), "utf8").split("\0").slice(0, -1);
      const stdin = fs.readFileSync(path.join(out, "stdin"), "utf8");
      if (id === "claude") {
        assert.deepEqual(args, AGENTS.claude.args());
        assert.equal(stdin, PROMPT_TEXT);
      } else if (id === "hermes") {
        assert.deepEqual(args, AGENTS.hermes.args());
        assert.equal(fs.readFileSync(path.join(out, "file"), "utf8"), PROMPT_TEXT);
        assert.equal(stdin, "");
      } else {
        assert.deepEqual(args, ["exec", PROMPT_TEXT]);
        assert.equal(stdin, "");
      }
      const cwd = fs.readFileSync(path.join(out, "cwd"), "utf8").trim();
      assert.ok(!fs.existsSync(cwd), `${cwd} was removed`);
    }
});

test("exit codes come back, a missing program is 127, and ~/ is the server's home", async () => {
  const home = temp(),
    out = temp();
  fakeAgent(path.join(home, "bin"), RECORD);
  // The program's folder is on PATH, as a launcher needs the node beside it.
  fs.writeFileSync(path.join(home, "bin", "helper"), '#!/bin/sh\necho ok > "$OUT/helper"\n', { mode: 0o755 });
  fs.appendFileSync(path.join(home, "bin", "agent"), "");
  const withHelper = fakeAgent(path.join(home, "bin2"), 'helper; exit 3');
  fs.copyFileSync(path.join(home, "bin", "helper"), path.join(home, "bin2", "helper"));
  fs.chmodSync(path.join(home, "bin2", "helper"), 0o755);
  let result = await onServer(remote.agentScript("~/bin2/agent", [], "stdin"), {
    home,
    env: { OUT: out },
  }).done;
  assert.equal(result.code, 3);
  assert.equal(fs.readFileSync(path.join(out, "helper"), "utf8").trim(), "ok");
  result = await onServer(remote.agentScript("/nonexistent/agent", [], "stdin"), { home }).done;
  assert.equal(result.code, 127);
  assert.ok(withHelper);
});

test("cancelling stops the agent on the server and removes its folder", async () => {
  const home = temp(),
    out = temp();
  const agent = fakeAgent(path.join(home, "bin"), 'echo $$ > "$OUT/pid"; pwd > "$OUT/cwd"; exec sleep 30');
  const run = onServer(remote.agentScript(agent, [], "stdin"), { home, env: { OUT: out } });
  let scriptPid;
  for (let i = 0; i < 100 && !(scriptPid && fs.existsSync(path.join(out, "cwd"))); i++) {
    await new Promise((r) => setTimeout(r, 50));
    scriptPid = /voices-pid (\d+)/.exec(run.stderr())?.[1];
  }
  const agentPid = Number(fs.readFileSync(path.join(out, "pid"), "utf8"));
  const started = Date.now();
  // What stopOnServer sends over SSH.
  spawnSync("sh", ["-c", `kill -TERM ${scriptPid}`]);
  const { code } = await run.done;
  assert.equal(code, 143);
  assert.ok(Date.now() - started < 5000);
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(agentPid, 0), "the agent is gone");
  assert.ok(!fs.existsSync(fs.readFileSync(path.join(out, "cwd"), "utf8").trim()));
});

test("the check finds agents on the login PATH and in the usual install folders", async () => {
  const home = temp();
  const exe = (rel) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), "#!/bin/sh\n", { mode: 0o755 });
  };
  exe(".local/bin/voices-fake-a");
  exe(".nvm/versions/node/v22.1.0/bin/voices-fake-b");
  exe("custom/voices-fake-c");
  fs.writeFileSync(path.join(home, ".profile"), 'PATH="$HOME/custom:$PATH"\n');
  const commands = {
    x: ["voices-fake-missing", "voices-fake-a"],
    y: ["voices-fake-b"],
    z: ["voices-fake-c"],
    w: ["voices-fake-d"],
  };
  const { code, stdout } = await onServer(
    remote.checkScript([...new Set(Object.values(commands).flat())]),
    { home },
  ).done;
  assert.equal(code, 0);
  const { system, found } = remote.parseCheck(stdout, commands);
  assert.ok(system.length > 0);
  assert.deepEqual(found, {
    x: path.join(home, ".local/bin/voices-fake-a"),
    y: path.join(home, ".nvm/versions/node/v22.1.0/bin/voices-fake-b"),
    z: path.join(home, "custom/voices-fake-c"),
    w: null,
  });
});

test("ssh failures are explained in words", () => {
  const server = { host: "vps", user: "me" };
  assert.match(remote.connectionProblem(server, "me@vps: Permission denied (publickey)."), /refused the key/);
  assert.match(
    remote.connectionProblem(server, "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed."),
    /won't send anything/,
  );
  assert.match(remote.connectionProblem(server, "ssh: Could not resolve hostname vps: nodename nor servname provided"), /Couldn't find vps/);
  assert.match(remote.connectionProblem({ ...server, port: 2222 }, "ssh: connect to host vps port 2222: Connection refused"), /port 2222/);
  assert.match(remote.connectionProblem(server, "voices-pid 12\nsomething odd"), /something odd/);
});

test("with a server, agents are where the check found them or where the user said", () => {
  const settings = {
    agentRunsOn: "server",
    agentServer: { host: "vps", user: "me" },
    serverFound: { claude: "/home/me/.local/bin/claude", codex: null },
    serverAgentPaths: { hermes: "~/hermes/bin/hermes" },
  };
  const agents = Object.fromEntries(listAgents(settings).map((a) => [a.id, a]));
  assert.equal(agents.claude.path, "/home/me/.local/bin/claude");
  assert.equal(agents.hermes.path, "~/hermes/bin/hermes");
  assert.equal(agents.codex.path, null);
  assert.equal(agents.claude.server, "me@vps");
  assert.equal(currentAgent(settings), "hermes");
  // Back on this computer, nothing from the server shows.
  assert.equal(listAgents({ ...settings, agentRunsOn: "computer" })[0].server, undefined);
});
