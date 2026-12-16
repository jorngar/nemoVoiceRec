// Checks the graphics fallback in the real desktop app. The GPU process is made to crash while
// Voices starts: Voices must save the next, safer level, log it and quit (the automatic
// restart is switched off here), and start at that level next time. The app is also killed
// outright during a start: the next start must step down. Run `npm run build` first.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const data = path.resolve(".runtime/graphics-smoke");
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
const env = { ...process.env, VOICES_DATA_DIR: data, VOICES_NO_RELAUNCH: "1" };
const graphicsFile = path.join(data, "graphics.json");
const saved = () => JSON.parse(fs.readFileSync(graphicsFile, "utf8"));
async function start() {
  const app = await electron.launch({ args: [".", "--production"], env });
  const page = await app.firstWindow();
  await page.getByText("All recordings").first().waitFor();
  const state = await app.evaluate(({ app }) => ({
    unsandboxedGpu: app.commandLine.hasSwitch("disable-gpu-sandbox"),
    inProcessGpu: app.commandLine.hasSwitch("in-process-gpu"),
    hardware: app.isHardwareAccelerationEnabled(),
    gpuProcess: app.getAppMetrics().some((m) => m.type === "GPU"),
  }));
  return { app, state };
}
async function crashGpu(app) {
  const gpu = (await app.evaluate(({ app }) => app.getAppMetrics())).find(
    (m) => m.type === "GPU",
  );
  assert.ok(gpu, "a GPU process is running");
  const exited = new Promise((resolve) => app.process().once("exit", resolve));
  process.kill(gpu.pid, "SIGSEGV");
  await exited;
}
const expected = [
  { unsandboxedGpu: false, inProcessGpu: false, hardware: true, gpuProcess: true },
  { unsandboxedGpu: true, inProcessGpu: false, hardware: true, gpuProcess: true },
  { unsandboxedGpu: true, inProcessGpu: false, hardware: false, gpuProcess: true },
];
for (const [level, state] of expected.entries()) {
  const started = await start();
  assert.deepEqual(started.state, state);
  await crashGpu(started.app);
  assert.equal(saved().level, level + 1);
  console.log(`level ${level} shows the app; GPU crash: saved level ${level + 1} and quit`);
}
let { app, state } = await start();
assert.equal(state.inProcessGpu, true);
assert.equal(state.hardware, false);
assert.equal(state.gpuProcess, false, "no separate GPU process at level 3");
await app.close();
assert.equal(saved().level, 3);
assert.equal(saved().starting, false, "a normal quit finishes the start");
console.log("level 3 (software drawing in the main process) shows the app with no GPU process");

// A start that dies outright, before its window has been up for 10 seconds.
fs.writeFileSync(graphicsFile, JSON.stringify({ version: "0.2.1", level: 0, starting: false }));
({ app } = await start());
assert.equal(saved().starting, true);
const died = new Promise((resolve) => app.process().once("exit", resolve));
app.process().kill("SIGKILL");
await died;
({ app, state } = await start());
assert.equal(state.unsandboxedGpu, true, "the start after an unfinished one steps down");
assert.equal(saved().level, 1);
await new Promise((r) => setTimeout(r, 11000));
assert.equal(saved().starting, false, "the start finishes after 10 seconds");
await app.close();
console.log("killed during a start: the next start used level 1 and then finished");

const log = fs.readFileSync(path.join(data, "logs", "voices.log"), "utf8");
for (const line of [
  /graphics: normal/,
  /GPU process ended: crashed/,
  /Restarting with graphics: GPU process without its sandbox/,
  /Restarting with graphics: software drawing in the main process/,
  /graphics: GPU process without its sandbox \(the last start didn't finish\)/,
  /Window loaded/,
  /Started/,
])
  assert.match(log, line);
console.log("log:\n" + log.trim().split("\n").slice(-8).join("\n"));
console.log("graphics smoke: ok");
