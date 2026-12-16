const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  LEVELS,
  SAFEST,
  readGraphics,
  saveGraphics,
  startLevel,
  applyLevel,
  gpuFailed,
  clearGpuCaches,
  logger,
} = require("../electron/graphics.cjs");

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices-graphics-"));

test("a saved level applies only to the app version that saved it", () => {
  const file = path.join(temp(), "graphics.json");
  assert.deepEqual(readGraphics(file, "0.2.1"), { level: 0, unfinished: false });
  saveGraphics(file, "0.2.1", 1, false);
  assert.deepEqual(readGraphics(file, "0.2.1"), { level: 1, unfinished: false });
  assert.deepEqual(readGraphics(file, "0.2.2"), { level: 0, unfinished: false });
  saveGraphics(file, "0.2.1", 2, true);
  assert.deepEqual(readGraphics(file, "0.2.1"), { level: 2, unfinished: true });
  fs.writeFileSync(file, JSON.stringify({ version: "0.2.1", level: 99 }));
  assert.equal(readGraphics(file, "0.2.1").level, SAFEST);
  fs.writeFileSync(file, "not json");
  assert.deepEqual(readGraphics(file, "0.2.1"), { level: 0, unfinished: false });
});

test("a start that never finished steps down one level, up to the safest", () => {
  assert.equal(startLevel({ level: 0, unfinished: false }), 0);
  assert.equal(startLevel({ level: 0, unfinished: true }), 1);
  assert.equal(startLevel({ level: 2, unfinished: true }), 3);
  assert.equal(startLevel({ level: SAFEST, unfinished: true }), SAFEST);
});

test("levels go from normal to software drawing in the main process", () => {
  const applied = (level) => {
    const switches = [];
    let software = false;
    applyLevel(
      {
        commandLine: { appendSwitch: (name) => switches.push(name) },
        disableHardwareAcceleration: () => (software = true),
      },
      level,
    );
    return { switches, software };
  };
  assert.deepEqual(applied(0), { switches: [], software: false });
  assert.deepEqual(applied(1), { switches: ["disable-gpu-sandbox"], software: false });
  assert.deepEqual(applied(2), { switches: ["disable-gpu-sandbox"], software: true });
  assert.deepEqual(applied(3), {
    switches: ["disable-gpu-sandbox", "in-process-gpu"],
    software: true,
  });
  // Never the sandbox of pages or call windows.
  for (const level of LEVELS) assert.ok(!level.switches.includes("no-sandbox"));
});

test("only a GPU process that ends on its own counts as a failed start", () => {
  assert.equal(gpuFailed({ type: "GPU", reason: "crashed", exitCode: -2147483645 }), true);
  assert.equal(gpuFailed({ type: "GPU", reason: "launch-failed", exitCode: 0 }), true);
  assert.equal(gpuFailed({ type: "GPU", reason: "clean-exit", exitCode: 0 }), false);
  assert.equal(gpuFailed({ type: "GPU", reason: "killed", exitCode: 1 }), false);
  assert.equal(gpuFailed({ type: "Utility", reason: "crashed", exitCode: 1 }), false);
});

test("GPU caches are cleared and nothing else", () => {
  const dir = temp();
  for (const name of ["GPUCache", "ShaderCache", "recordings"]) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "x"), "x");
  }
  clearGpuCaches([dir, path.join(dir, "missing")]);
  assert.deepEqual(fs.readdirSync(dir), ["recordings"]);
});

test("the log appends lines and starts again past its limit", () => {
  const file = path.join(temp(), "logs", "voices.log");
  const log = logger(file, 200);
  log("first");
  assert.match(fs.readFileSync(file, "utf8"), /Z first\n$/);
  for (let i = 0; i < 10; i++) log("x".repeat(30));
  assert.ok(fs.existsSync(file.replace(/\.log$/, ".old.log")));
  assert.ok(fs.statSync(file).size <= 200 + 80);
});
