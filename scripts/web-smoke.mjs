// Checks the web version end to end in real Chrome, against the real server on this computer:
// the first administrator is added on the command line and chooses a password from the link;
// a call playing in another tab (a 440 Hz tone) is recorded together with the microphone (a
// pulsing 1000 Hz tone) while the connection drops for a few seconds, and every second of
// both must be in the saved recording; a tab closed while recording loses nothing that had
// arrived; NVIDIA's AMI sample is imported and transcribed while the page is closed and opened
// again; and an invited second person sees none of it. Needs Chrome, scripts/setup-runtime.sh
// and `npm run build:hosted`. With --url and --link it runs against another server instead.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const option = (name) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? "" : process.argv[i + 1];
};
const out = path.resolve(".runtime/web-smoke");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PASSWORD = "quiet river morning";
let site = option("--url"),
  link = option("--link"),
  server = null;
if (!site) {
  const port = 18080;
  site = `http://localhost:${port}`;
  const env = {
    ...process.env,
    VOICES_DATA: path.join(out, "data"),
    VOICES_URL: site,
    PORT: String(port),
    VOICES_FFMPEG: path.resolve(".runtime/ffmpeg/darwin-arm64/ffmpeg"),
    VOICES_ENGINE: path.resolve(".runtime/engine/0.3.1/bin/nemo-speech"),
    VOICES_MODEL: path.resolve(".runtime/models/Nemotron-3-Diarization.q8_0.gguf"),
    NEMO_SPEECH_MODEL_DIR: path.resolve(".runtime/model-cache/models"),
  };
  const added = execFileSync(process.execPath, ["server/cli.cjs", "add", "ana@example.com", "--name", "Ana", "--admin"], { env }).toString();
  link = /#link=([\w-]+)/.exec(added)[1];
  server = spawn(process.execPath, ["server/main.cjs"], { env, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((r) => server.stdout.once("data", r));
}
// A mono 16-bit WAV of `seconds`, from f(t).
function wav(file, seconds, f, rate = 48000) {
  const n = seconds * rate,
    b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(f(i / rate) * 32767), 44 + i * 2);
  fs.writeFileSync(file, b);
}
const microphone = path.join(out, "microphone.wav");
wav(microphone, 10, (t) => (t % 0.5 < 0.25 ? 0.5 * Math.sin(2 * Math.PI * 1000 * t) : 0));
// How loud one frequency is in every 50 ms of a recording (Goertzel). Short slices, because
// two sound sources shift slightly against each other, which fools a longer measurement.
const SLICE = 800;
function tone(bytes, frequency) {
  const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length)),
    k = 2 * Math.cos((2 * Math.PI * frequency) / 16000),
    levels = [];
  for (let s = 0; s + SLICE <= samples.length; s += SLICE) {
    let a = 0,
      b = 0;
    for (let i = s; i < s + SLICE; i++) [a, b] = [samples[i] / 32768 + k * a - b, a];
    levels.push((2 * Math.sqrt(Math.max(0, a * a + b * b - k * a * b))) / SLICE);
  }
  return levels;
}
const seconds = (levels) =>
  Array.from({ length: Math.floor(levels.length / 20) }, (_, i) => levels.slice(i * 20, i * 20 + 20).reduce((x, y) => x + y) / 20);
const call = http
  .createServer((_q, r) =>
    r.writeHead(200, { "Content-Type": "text/html" }).end(
      "<title>CallTab</title><button>join</button><script>document.querySelector('button').onclick=()=>{const c=new AudioContext(),o=c.createOscillator(),g=c.createGain();g.gain.value=.3;o.frequency.value=440;o.connect(g).connect(c.destination);o.start()}</script>",
    ),
  )
  .listen(0, "127.0.0.1");
await new Promise((r) => call.once("listening", r));

const browser = await chromium.launch({
  channel: "chrome",
  // Playwright mutes Chrome, which would also silence what a tab shares.
  ignoreDefaultArgs: ["--mute-audio"],
  args: [
    "--auto-select-tab-capture-source-by-title=CallTab",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${microphone}`,
    ...(option("--insecure") ? ["--ignore-certificate-errors"] : []),
  ],
});
const errors = [];
let current = () => null;
// What the page did while starting to record, for a failure to show where it stopped.
const watch = () => {
  const steps = (window.steps = []),
    t0 = performance.now(),
    log = (s) => steps.push(`${Math.round(performance.now() - t0)} ${s}`);
  const devices = navigator.mediaDevices;
  for (const name of ["getDisplayMedia", "getUserMedia"]) {
    const real = devices[name].bind(devices);
    devices[name] = (o) => (log(name), real(o).then((s) => (log(`${name} ok`), s), (e) => (log(`${name} ${e.name}`), Promise.reject(e))));
  }
  const Base = window.AudioContext;
  window.AudioContext = class extends Base {
    constructor(o) {
      super(o);
      log(`audio ${this.state}`);
      this.addEventListener("statechange", () => log(`audio now ${this.state}`));
    }
  };
};
const open = async (context) => {
  const page = await context.newPage();
  await page.addInitScript(watch);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
};
const person = (permissions = ["microphone", "clipboard-read", "clipboard-write"]) =>
  browser.newContext({ viewport: { width: 1260, height: 850 }, ...(permissions ? { permissions } : {}), ignoreHTTPSErrors: !!option("--insecure") });
try {
  const ana = await person();
  const tab = await ana.newPage();
  await tab.goto(`http://127.0.0.1:${call.address().port}`);
  await tab.click("button");

  // The link, once.
  let page = await open(ana);
  current = () => page;
  await page.goto(`${site}/#link=${link}`);
  await page.getByRole("heading", { name: "Hello, Ana." }).waitFor();
  await page.screenshot({ path: path.join(out, "1-link.png") });
  await page.getByLabel("New password").fill(PASSWORD);
  await page.getByLabel("The same again").fill(PASSWORD);
  await page.getByRole("button", { name: "Save and sign in" }).click();
  await page.getByRole("button", { name: "Start a recording" }).waitFor();
  assert.ok(!page.url().includes("link="), "the link is gone from the address");
  const cookies = await ana.cookies();
  assert.ok(cookies[0].httpOnly && cookies[0].secure);
  // The same window as the desktop app.
  for (const name of ["All recordings", "Favorites", "Recently deleted", "Import audio", "Record a call", "New recording", "Settings"])
    assert.ok(await page.getByRole("button", { name }).first().isVisible(), name);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Add a connection" }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Add a connection" }).isEnabled());
  await page.getByRole("button", { name: "Close settings" }).click();
  console.log("signed in from the one-time link");

  // Records the call and the microphone, through a dropped connection.
  await page.getByRole("button", { name: "Start a recording" }).click();
  await page.getByRole("dialog", { name: "Record a call" }).waitFor();
  await page.screenshot({ path: path.join(out, "2-guide.png") });
  await page.getByRole("button", { name: "Choose what to share" }).click();
  await page.getByText("LISTENING TO THIS COMPUTER AND YOUR MICROPHONE").waitFor();
  await sleep(4000);
  await ana.setOffline(true);
  await page.getByText("The connection to the server is down.").waitFor({ timeout: 40000 });
  await page.screenshot({ path: path.join(out, "3-offline.png") });
  await sleep(5000);
  await ana.setOffline(false);
  await page.getByText("The connection to the server is down.").waitFor({ state: "detached", timeout: 40000 });
  await sleep(3000);
  const shown = await page.locator(".capture-time").textContent();
  await page.getByRole("button", { name: "Stop & save" }).click();
  await page.getByText("Recording saved on your Voices server").waitFor({ timeout: 60000 });
  const [first] = await page.evaluate(() => fetch("/api/recordings").then((r) => r.json()));
  const sound = Buffer.from(await page.evaluate((id) => fetch(`/api/recordings/${id}/audio`).then((r) => r.arrayBuffer()).then((b) => Array.from(new Uint8Array(b))), first.id));
  const theirs = tone(sound, 440),
    mine = tone(sound, 1000);
  const round = (levels) => seconds(levels).map((v) => v.toFixed(2)).join(" ");
  console.log(`recorded ${first.duration.toFixed(1)} s (the window showed ${shown}); call per second: ${round(theirs)}; microphone: ${round(mine)}`);
  const [m, s] = /(\d+):(\d+)/.exec(shown).slice(1).map(Number);
  assert.ok(Math.abs(first.duration - (m * 60 + s)) < 2.5, "nothing is missing");
  // The first second may have a short glitch while the two sources line up.
  assert.ok(theirs.slice(20, -4).every((v) => v > 0.2), "no 50 ms of the call is missing, offline or not");
  assert.ok(seconds(mine).slice(0, -1).every((v) => v > 0.05), "the microphone is in every second");
  await page.locator(".player").waitFor();
  const played = await page.evaluate(async () => {
    const a = document.querySelector("audio");
    a.muted = true;
    await a.play();
    a.currentTime = 5;
    await new Promise((r) => setTimeout(r, 1200));
    a.pause();
    return a.currentTime;
  });
  assert.ok(played > 5.5, "plays from the middle");
  await page.screenshot({ path: path.join(out, "4-recording.png") });

  // Sharing stops, and is started again in the same recording. A person can only click a tab
  // they are looking at, but a test can click one behind another, and Chrome then refuses to
  // share; on a busy computer it may have shown the call's tab after the first recording.
  await page.bringToFront();
  await page.getByRole("button", { name: "Record a call" }).click();
  await page.getByRole("button", { name: "Choose what to share" }).click();
  await page.getByText("LISTENING TO THIS COMPUTER AND YOUR MICROPHONE").waitFor();
  await sleep(2500);
  await tab.close();
  await page.getByText("This computer’s sound isn’t being recorded, only your microphone.").waitFor();
  const tab2 = await ana.newPage();
  await tab2.goto(`http://127.0.0.1:${call.address().port}`);
  await tab2.click("button");
  await page.bringToFront();
  await page.getByRole("button", { name: "Share it" }).click();
  await page.getByText("only your microphone.").waitFor({ state: "detached" });
  await sleep(3500);
  // Now the whole page goes away mid-recording.
  await page.close({ runBeforeUnload: false });
  console.log("sharing stopped and came back; then the page was closed while recording");
  await sleep(32000);
  page = await open(ana);
  await page.goto(site);
  await page.getByText(/A recording from .* was interrupted/).waitFor();
  await page.screenshot({ path: path.join(out, "5-interrupted.png") });
  await page.getByRole("button", { name: "Save it" }).click();
  await page.getByRole("heading", { name: /^Interrupted recording/ }).waitFor({ timeout: 60000 });
  const rescued = (await page.evaluate(() => fetch("/api/recordings").then((r) => r.json())))[0];
  console.log(`the interrupted recording was saved: ${rescued.duration.toFixed(1)} s`);
  assert.ok(rescued.duration > 6);

  // A real conversation: imported, transcribed on the server while the page is away.
  if (!option("--skip-speech")) {
    await page.locator("input[type=file]").setInputFiles(".runtime/nemo-source/test_files/diar/ami_en2002d_2132.wav");
    await page.getByRole("heading", { name: "ami_en2002d_2132", exact: true }).waitFor({ timeout: 60000 });
    const started = Date.now();
    await page.getByRole("button", { name: "Transcribe recording", exact: true }).click();
    await page.getByText(/so you can close this tab/).waitFor();
    await page.close({ runBeforeUnload: false });
    await sleep(2000);
    page = await open(ana);
    await page.goto(site);
    await page.getByText(/ami_en2002d_2132/).first().click();
    await page.getByRole("button", { name: "Transcribe again", exact: true }).waitFor({ timeout: 1200000 });
    const item = (await page.evaluate(() => fetch("/api/recordings").then((r) => r.json()))).find((r) => r.transcribed);
    const words = item.turns.map((t) => t.text).join(" ").split(/\s+/).filter(Boolean).length;
    console.log(`transcribed 60 s of speech in ${Math.round((Date.now() - started) / 1000)} s with the page closed and opened again: ${words} words, ${new Set(item.turns.map((t) => t.speaker)).size} speakers`);
    assert.ok(words > 120 && words < 160, String(words));
    await page.screenshot({ path: path.join(out, "6-transcript.png") });
  }

  // Someone else.
  await page.getByRole("button", { name: "Settings" }).click();
  const form = page.getByRole("form", { name: "Add a person" });
  await form.getByLabel("Email").fill("ben@example.com");
  await form.getByLabel("Name").fill("Ben");
  await form.getByRole("button", { name: "Add person" }).click();
  const invitation = await page.locator(".people-link code").textContent();
  await page.locator(".people").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(out, "7-people.png") });
  const ben = await person(null);
  // Nobody is there to answer the browser's question, so it waits until the test does.
  await ben.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise((answer) => (window.answer = answer));
  });
  const his = await open(ben);
  await his.goto(site);
  await his.getByRole("heading", { name: "Welcome back." }).waitFor();
  await his.screenshot({ path: path.join(out, "8-sign-in.png") });
  await his.goto(invitation);
  await his.reload();
  await his.getByLabel("New password").fill("another long password");
  await his.getByLabel("The same again").fill("another long password");
  await his.getByRole("button", { name: "Save and sign in" }).click();
  await his.getByRole("button", { name: "Start a recording" }).waitFor();
  assert.deepEqual(await his.evaluate(() => fetch("/api/recordings").then((r) => r.json())), []);
  assert.equal(await his.evaluate((id) => fetch(`/api/recordings/${id}/audio`).then((r) => r.status), first.id), 404);
  // A browser that hasn't asked about the microphone yet asks before anything is shared.
  await his.getByRole("button", { name: "Record a call" }).click();
  await his.getByText("First, allow the microphone").waitFor();
  assert.ok(await his.getByRole("button", { name: "Choose what to share" }).isDisabled());
  await his.screenshot({ path: path.join(out, "9-microphone.png") });
  await his.evaluate(() => window.answer(new MediaStream()));
  await his.getByText("First, allow the microphone").waitFor({ state: "detached" });
  assert.ok(await his.getByRole("button", { name: "Choose what to share" }).isEnabled());
  await his.getByRole("button", { name: "Close", exact: true }).click();
  await his.getByRole("button", { name: "Settings" }).click();
  assert.equal(await his.getByRole("form", { name: "Add a person" }).count(), 0);
  await his.getByRole("button", { name: "Sign out" }).click();
  await his.getByRole("heading", { name: "Welcome back." }).waitFor();
  console.log("a second person sees none of it, can't manage people, and can sign out");
  assert.deepEqual(errors, []);
} catch (error) {
  const page = current();
  await page?.screenshot({ path: path.join(out, "failed.png") }).catch(() => {});
  console.log("on screen:", await page?.locator("[role=alert], .eyebrow").allTextContents().catch(() => []), errors);
  console.log("steps:", (await page?.evaluate(() => window.steps.slice(-20)).catch(() => [])) || []);
  throw error;
} finally {
  await browser.close();
  call.close();
  server?.kill();
}
console.log("web smoke: ok");
