const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  AGENTS,
  agentPath,
  currentAgent,
  runAgent,
} = require("../electron/agents.cjs");
// A stand-in harness that reports how it was called, so each prompt route is checked
// without a real agent or model.
function fake(dir, body) {
  const script = path.join(dir, "fake-agent");
  fs.writeFileSync(script, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return script;
}
const scratch = () =>
  fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "voices-"));
test("the prompt reaches each harness by its own route and only stdout is kept", async (t) => {
  if (process.platform === "win32") return t.skip("needs a POSIX shell");
  const dir = scratch();
  try {
    const echo = fake(
      dir,
      'echo "args:$*"; [ -f prompt.txt ] && echo "file:$(cat prompt.txt)"; echo "stdin:$(cat)"; echo noise >&2',
    );
    const run = (id) =>
      runAgent(id, echo, "PROMPT", path.join(dir, "work"), () => {});
    assert.match(
      await run("hermes"),
      /--toolsets todo --ignore-rules\nfile:PROMPT\nstdin:$/,
    );
    assert.match(
      await run("claude"),
      /--tools  --strict-mcp-config .*\nstdin:PROMPT$/,
    );
    assert.match(
      await run("codex"),
      /^args:exec --sandbox read-only .* -\nstdin:PROMPT$/,
    );
    assert.equal(await run("deepseek"), "args:exec PROMPT\nstdin:");
    assert.ok(!fs.existsSync(path.join(dir, "work/prompt.txt")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("a failing harness reports its last error lines", async (t) => {
  if (process.platform === "win32") return t.skip("needs a POSIX shell");
  const dir = scratch();
  try {
    const broken = fake(
      dir,
      'echo "session_id: 1" >&2; echo "not logged in" >&2; exit 3',
    );
    await assert.rejects(
      runAgent("claude", broken, "PROMPT", path.join(dir, "work"), () => {}),
      /^Error: not logged in$/,
    );
    const silent = fake(dir, "exit 0");
    await assert.rejects(
      runAgent("codex", silent, "PROMPT", path.join(dir, "work"), () => {}),
      /Codex did not return anything/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("Antigravity runs with every tool denied, answers in JSON and its conversation is deleted", async (t) => {
  if (process.platform === "win32") return t.skip("needs a POSIX shell");
  const dir = scratch();
  try {
    // Logs each call next to itself; answers like `agy --output-format json`.
    const agy = fake(
      dir,
      [
        'echo "$*" >> "$0.log"',
        '[ "$1" = conversations ] && exit 0',
        'case "$*" in *FAIL*) printf "%s\\n" \'{"conversation_id":"conv-0002","status":"ERROR","response":"","error":"quota reached"}\'; exit 3;; esac',
        'echo "warning: something minor"',
        'printf "%s\\n" \'{"conversation_id":"conv-0001","status":"SUCCESS","response":"## Notes\\n- done\\n"}\'',
      ].join("\n"),
    );
    const text = await runAgent(
      "antigravity",
      agy,
      "PROMPT",
      path.join(dir, "work"),
      () => {},
    );
    assert.equal(text, "## Notes\n- done");
    const [run, cleanup] = fs.readFileSync(agy + ".log", "utf8").trim().split("\n");
    const settings = JSON.parse(run.match(/--settings (\{.*\}) --disable/)[1]);
    assert.equal(settings.toolPermission, "strict");
    for (const rule of [
      "command(*)",
      "read_file(*)",
      "write_file(*)",
      "mcp(*)",
      "read_url(*)",
      "execute_url(*)",
    ])
      assert.ok(settings.permissions.deny.includes(rule), rule);
    assert.match(run, /--output-format json --print=PROMPT$/);
    assert.equal(cleanup, "conversations clean --yes conv-0001");
    await assert.rejects(
      runAgent("antigravity", agy, "FAIL", path.join(dir, "work"), () => {}),
      /^Error: quota reached$/,
    );
    assert.match(
      fs.readFileSync(agy + ".log", "utf8"),
      /conversations clean --yes conv-0002\n$/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("Antigravity is found as agy", () => {
  assert.deepEqual(AGENTS.antigravity.commands, ["agy"]);
  assert.equal(AGENTS.antigravity.input, "argument");
});
test("prompt length on the command line is counted in bytes", async (t) => {
  if (process.platform === "win32") return t.skip("Windows counts characters");
  // 500,000 characters, but 1,000,000 bytes: over the limit.
  await assert.rejects(
    runAgent("antigravity", "/nonexistent", "é".repeat(5e5), "/nonexistent", () => {}),
    /too long to hand to Antigravity/,
  );
});
test("a prompt too long for the command line is refused before starting", async () => {
  await assert.rejects(
    runAgent(
      "deepseek",
      "/nonexistent",
      "x".repeat(1e6),
      "/nonexistent",
      () => {},
    ),
    /too long to hand to DeepSeek/,
  );
});
test("chosen paths win, and the legacy Hermes setting is still honoured", () => {
  assert.equal(
    agentPath({ agentPaths: { codex: "/x/codex" } }, "codex"),
    "/x/codex",
  );
  assert.equal(agentPath({ hermesPath: "/x/hermes" }, "hermes"), "/x/hermes");
  assert.equal(currentAgent({ agent: "codex" }), "codex");
  assert.ok(currentAgent({ agent: "removed-agent" }) in AGENTS);
});
