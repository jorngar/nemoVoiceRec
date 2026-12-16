// Checks that a new recording hears this computer's sound, not only the microphone: a tone
// that another program plays (afplay) while Voices records must be in the saved recording.
// macOS only. Run `npm run build` first. Needs FFmpeg (scripts/fetch-ffmpeg.mjs, or one on
// this computer) and, for the app that runs this script (your terminal), Screen & System
// Audio Recording and Microphone permission already granted: it skips rather than prompt.
// The computer's output is muted while the tone plays and restored afterwards.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
const osascript = (script) =>
  execFileSync("osascript", ["-e", script]).toString().trim();
function tone(frequency, seconds, rate = 48000) {
  const samples = seconds * rate,
    b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF");
  b.writeUInt32LE(36 + samples * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / rate) * 12000), 44 + i * 2);
  return b;
}
// Energy at one frequency (Goertzel) in 16 kHz samples.
function power(samples, frequency) {
  const k = (2 * Math.cos((2 * Math.PI * frequency) / 16000));
  let a = 0, b = 0;
  for (const x of samples) [a, b] = [x + k * a - b, a];
  return (a * a + b * b - k * a * b) / samples.length;
}
if (process.platform !== "darwin") {
  console.log("Skipped: this check plays a tone with macOS afplay.");
  process.exit(0);
}
const data = path.resolve(".runtime/record-smoke");
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
const sound = path.join(data, "tone.wav");
writeFileSync(sound, tone(440, 5));
const app = await electron.launch({
  args: [".", "--production"],
  env: { ...process.env, VOICES_DATA_DIR: data },
  timeout: 30000,
});
let muted = null;
try {
  const access = await app.evaluate(({ systemPreferences }) => ({
    microphone: systemPreferences.getMediaAccessStatus("microphone"),
    screen: systemPreferences.getMediaAccessStatus("screen"),
  }));
  if (access.screen !== "granted" || access.microphone === "not-determined") {
    console.log(`Skipped: permissions are ${JSON.stringify(access)}.`);
    process.exitCode = 2;
  } else {
    const window = await app.firstWindow();
    const errors = [];
    window.on("pageerror", (e) => errors.push(e.message));
    muted = osascript("output muted of (get volume settings)");
    osascript("set volume with output muted");
    await window.getByRole("button", { name: "New recording" }).click();
    await window.getByText(/^LISTENING TO THIS COMPUTER/).waitFor();
    const heard = await window.locator(".capture-view .eyebrow").textContent();
    await window.waitForTimeout(1000);
    await new Promise((resolve) => spawn("afplay", [sound]).on("close", resolve));
    await window.waitForTimeout(500);
    const banner = await window.getByRole("alert").textContent().catch(() => "");
    await window.getByRole("button", { name: "Stop & save" }).click();
    await window
      .getByRole("heading", { name: /^New recording/ })
      .waitFor({ timeout: 60000 });
    const [item] = await window.evaluate(() => window.voices.list());
    const wav = readFileSync(path.join(data, "recordings", `${item.id}.wav`));
    const samples = new Float32Array((wav.length - 44) / 2);
    for (let i = 0; i < samples.length; i++)
      samples[i] = wav.readInt16LE(44 + i * 2) / 32768;
    // The loudest second, and how much of it is the tone rather than anything else.
    let best = 0, start = 0;
    for (let s = 0; s + 16000 <= samples.length; s += 4000) {
      const p = power(samples.subarray(s, s + 16000), 440);
      if (p > best) [best, start] = [p, s];
    }
    const window440 = samples.subarray(start, start + 16000);
    const others = Math.max(...[300, 700, 1000, 1500].map((f) => power(window440, f)));
    const result = {
      heard,
      banner,
      duration: item.duration,
      tone: Number(best.toExponential(2)),
      others: Number(others.toExponential(2)),
    };
    console.log(JSON.stringify(result));
    assert.ok(item.duration > 5 && item.duration < 12, `duration ${item.duration}`);
    assert.ok(best > 1e-4 && best > 20 * others, "the tone played by this computer was not recorded");
    assert.deepEqual(errors, []);
  }
} finally {
  if (muted === "false") osascript("set volume without output muted");
  await app.close();
  rmSync(data, { recursive: true, force: true });
}
