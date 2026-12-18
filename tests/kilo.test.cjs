const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { AGENTS, runAgent, listAgents } = require("../electron/agents.cjs");
const remote = require("../electron/remote.cjs");
const { installKilo, kiloPackage } = require("../electron/tools.cjs");

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices-kilo-"));
// A stand-in kilo: records its arguments, input and lockdown, answers like `kilo run --format
// json`, and records `session delete`.
function fakeKilo(dir, { fail = false } = {}) {
  const file = path.join(dir, "kilo");
  fs.writeFileSync(
    file,
    `#!/bin/sh
if [ "$1" = session ]; then echo "$*" >> "${dir}/deleted"; exit 0; fi
printf '%s\\n' "$@" > "${dir}/args"
cat > "${dir}/stdin"
printf '%s' "$KILO_CONFIG_CONTENT" > "${dir}/config"
env | grep '^KILO_DISABLE_' | sort > "${dir}/disabled"
${
  fail
    ? `echo '{"type":"error","sessionID":"ses_abc12345","error":{"name":"UnknownError","data":{"message":"Rate limit reached for free models."}}}'`
    : `echo '{"type":"step_start","sessionID":"ses_abc12345","part":{"type":"step-start"}}'
echo '{"type":"text","sessionID":"ses_abc12345","part":{"type":"text","text":"## Overview\\\\nThe launch moves to Friday."}}'
echo '{"type":"step_finish","sessionID":"ses_abc12345","part":{"type":"step-finish","cost":0}}'`
}
`,
    { mode: 0o755 },
  );
  return file;
}

test("Kilo Code gets the prompt on stdin, every tool denied, and its session is deleted", async () => {
  const dir = temp(),
    kilo = fakeKilo(dir);
  const text = await runAgent("kilo", kilo, "Speaker 1: it's \"Friday\"", path.join(dir, "work"), () => {});
  assert.equal(text, "## Overview\nThe launch moves to Friday.");
  assert.deepEqual(fs.readFileSync(path.join(dir, "args"), "utf8").trim().split("\n"), [
    "run", "--pure", "--format", "json", "-m", "kilo/kilo-auto/free",
  ]);
  assert.equal(fs.readFileSync(path.join(dir, "stdin"), "utf8"), "Speaker 1: it's \"Friday\"");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "config"), "utf8")), { permission: { "*": "deny" } });
  const disabled = fs.readFileSync(path.join(dir, "disabled"), "utf8");
  for (const name of ["SHARE", "SESSION_INGEST", "PROJECT_CONFIG", "EXTERNAL_SKILLS", "CLAUDE_CODE"])
    assert.match(disabled, new RegExp(`KILO_DISABLE_${name}=1`));
  assert.equal(fs.readFileSync(path.join(dir, "deleted"), "utf8").trim(), "session delete ses_abc12345");
});

test("Kilo Code's errors are shown, and the session is still deleted", async () => {
  const dir = temp(),
    kilo = fakeKilo(dir, { fail: true });
  await assert.rejects(runAgent("kilo", kilo, "x", path.join(dir, "work"), () => {}), /Rate limit reached for free models/);
  assert.equal(fs.readFileSync(path.join(dir, "deleted"), "utf8").trim(), "session delete ses_abc12345");
});

test("on a server, the lockdown travels with it", async (t) => {
  // ssh runs the command with the server's login shell; zsh (macOS's) is the strictest case.
  if (spawnSync("zsh", ["-c", "true"]).error) return t.skip("needs zsh");
  const dir = temp(),
    kilo = fakeKilo(dir);
  const script = remote.agentScript(kilo, AGENTS.kilo.args(remote.PROMPT), AGENTS.kilo.input, AGENTS.kilo.env);
  const result = spawnSync("zsh", ["-c", remote.sshCommand(script)], {
    input: "hello",
    env: { PATH: "/usr/bin:/bin", HOME: dir, SHELL: "/bin/sh" },
  });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "config"), "utf8")), { permission: { "*": "deny" } });
  assert.equal(fs.readFileSync(path.join(dir, "stdin"), "utf8"), "hello");
});

test("Kilo Code can be installed by Voices; on a server it can't", () => {
  const local = listAgents({}).find((a) => a.id === "kilo");
  assert.equal(local.installable, true);
  const onServer = listAgents({ agentRunsOn: "server", agentServer: { host: "vps" } }).find((a) => a.id === "kilo");
  assert.equal(onServer.installable, undefined);
  assert.equal(kiloPackage("darwin", "arm64"), "@kilocode/cli-darwin-arm64");
  assert.equal(kiloPackage("win32", "x64"), "@kilocode/cli-windows-x64");
  assert.equal(kiloPackage("win32", "arm64"), "@kilocode/cli-windows-arm64");
});

// A stand-in npm registry serving one Kilo package.
async function registry(version, { integrity } = {}) {
  const dir = temp();
  fs.mkdirSync(path.join(dir, "package/bin/tree-sitter"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package/bin/kilo"), "#!/bin/sh\necho kilo " + version + "\n");
  fs.writeFileSync(path.join(dir, "package/bin/tree-sitter/x.wasm"), "wasm");
  fs.writeFileSync(path.join(dir, "package/package.json"), "{}");
  const tgz = path.join(dir, "pkg.tgz");
  execFileSync("tar", ["-czf", tgz, "-C", dir, "package"]);
  const body = fs.readFileSync(tgz);
  const server = http.createServer((request, response) => {
    if (request.url.endsWith("/latest"))
      return response.end(
        JSON.stringify({
          version,
          dist: {
            tarball: `http://127.0.0.1:${server.address().port}/pkg.tgz`,
            integrity: integrity || `sha512-${crypto.createHash("sha512").update(body).digest("base64")}`,
          },
        }),
      );
    if (request.url === "/pkg.tgz") return response.writeHead(200, { "Content-Length": body.length }).end(body);
    response.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("installing checks the download against the registry's SHA-512 and replaces older versions", async () => {
  const directory = path.join(temp(), "tools/kilo");
  let server = await registry("7.8.40");
  const progress = [];
  const first = await installKilo({ directory, platform: "darwin", arch: "arm64", registry: server.url, onProgress: (p) => progress.push(p) });
  await server.close();
  assert.equal(first.version, "7.8.40");
  assert.equal(execFileSync(first.program).toString().trim(), "kilo 7.8.40");
  assert.ok(fs.existsSync(path.join(directory, "7.8.40/bin/tree-sitter/x.wasm")));
  assert.ok(progress.at(-1).verifying);
  assert.deepEqual(fs.readdirSync(directory), ["7.8.40"]);
  server = await registry("7.9.0");
  const second = await installKilo({ directory, platform: "darwin", arch: "arm64", registry: server.url });
  await server.close();
  assert.equal(second.version, "7.9.0");
  assert.deepEqual(fs.readdirSync(directory), ["7.9.0"]);
});

test("a download that doesn't match its checksum is not installed", async () => {
  const directory = path.join(temp(), "tools/kilo");
  const server = await registry("7.8.40", { integrity: `sha512-${Buffer.alloc(64).toString("base64")}` });
  await assert.rejects(
    installKilo({ directory, platform: "darwin", arch: "arm64", registry: server.url }),
    /didn't match its checksum/,
  );
  await server.close();
  assert.deepEqual(fs.readdirSync(directory), []);
});
