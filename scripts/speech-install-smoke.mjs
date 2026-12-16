// Checks Install transcription end to end in the built Mac app (release/mac-arm64), with the
// real downloads: a fresh library has no transcription, so the recording offers Install
// transcription; the engine (GitHub), the speaker model (Hugging Face) and both speech models
// (the engine's pull) download, checked, with a progress banner; then NVIDIA's AMI sample is
// transcribed. About 1.5 GB. Run `npm run build:mac` first.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const data = path.resolve(".runtime/speech-install-smoke");
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
const app = await electron.launch({
  executablePath: path.resolve("release/mac-arm64/Voices.app/Contents/MacOS/Voices"),
  // Models in the scratch folder too (a location.json on this computer could move them).
  env: { ...process.env, VOICES_DATA_DIR: data, NEMO_SPEECH_MODEL_DIR: path.join(data, "models") },
  timeout: 30000,
});
try {
  const win = await app.firstWindow();
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  await win.getByRole("button", { name: "Import audio", exact: true }).first().waitFor();
  await win.locator("input[type=file]").setInputFiles(".runtime/nemo-source/test_files/diar/ami_en2002d_2132.wav");
  await win.getByRole("heading", { name: "ami_en2002d_2132", exact: true }).waitFor();
  const install = win.getByRole("button", { name: "Install transcription", exact: true });
  await install.waitFor();
  const started = Date.now();
  await install.click();
  const banner = win.locator(".setup-banner");
  await banner.waitFor();
  let shot = false,
    last = "";
  for (;;) {
    if (await win.getByRole("button", { name: "Transcribe recording", exact: true }).count()) break;
    if (await win.locator(".setup-banner.failed").count())
      throw new Error(`install failed: ${await banner.textContent()}`);
    const text = (await banner.count()) ? (await banner.textContent()) || "" : "";
    const step = /\((\d) of 4\)/.exec(text)?.[1];
    if (step && step !== last) {
      console.log(`${Math.round((Date.now() - started) / 1000)} s: ${text.replace("You can record meanwhile.", "").trim()}`);
      last = step;
    }
    if (!shot && step === "3" && /\d+%/.test(text)) {
      await win.screenshot({ path: path.join(data, "installing.png") });
      shot = true;
    }
    if (Date.now() - started > 25 * 60 * 1000) throw new Error("install took over 25 minutes");
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(`installed in ${Math.round((Date.now() - started) / 1000)} s`);
  for (const file of ["speech/0.3.1/bin/nemo-speech", "speech/0.3.1/VERSION", "models/Nemotron-3-Diarization.q8_0.gguf"])
    assert.ok(fs.existsSync(path.join(data, file)), file);
  await win.getByRole("button", { name: "Transcribe recording", exact: true }).click();
  await win.getByRole("button", { name: "Transcribe again", exact: true }).waitFor({ timeout: 600000 });
  const json = fs.readdirSync(path.join(data, "recordings")).find((f) => f.endsWith(".json"));
  const item = JSON.parse(fs.readFileSync(path.join(data, "recordings", json), "utf8"));
  const words = item.turns.map((t) => t.text).join(" ").split(/\s+/).filter(Boolean).length;
  console.log(JSON.stringify({ words, turns: item.turns.length, speakers: [...new Set(item.turns.map((t) => t.speaker))] }));
  assert.equal(words, 139);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}
console.log("speech install smoke: ok");
