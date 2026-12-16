// Checks call recording end to end in the real desktop app, without a real call: a local
// page that plays a tone stands in for the call service. Voices joins it, records the
// window's sound to disk, leaves, and the saved recording must contain the tone.
// Run `npm run build` first. Needs FFmpeg (scripts/fetch-ffmpeg.mjs, or one on this computer).
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { rmSync } from "node:fs";
const page = `<!doctype html><title>Test call</title><h1>Test call</h1><script>
  const context = new AudioContext(), tone = context.createOscillator(), gain = context.createGain();
  tone.frequency.value = 440; gain.gain.value = 0.5;
  tone.connect(gain).connect(context.destination); tone.start();
</script>`;
const server = http
  .createServer((_request, response) =>
    response.writeHead(200, { "Content-Type": "text/html" }).end(page),
  )
  .listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const data = path.resolve(".runtime/call-smoke");
rmSync(data, { recursive: true, force: true });
const app = await electron.launch({
  args: [".", "--production"],
  env: { ...process.env, VOICES_DATA_DIR: data },
  timeout: 30000,
});
try {
  const window = await app.firstWindow();
  const errors = [];
  window.on("pageerror", (e) => errors.push(e.message));
  await window.getByRole("button", { name: "Record a call" }).click();
  // Anything that is not a supported call service is refused.
  await window.getByLabel("Call link").fill("https://example.com/call");
  await window.getByRole("button", { name: "Join and record" }).click();
  await window
    .getByRole("alert")
    .getByText("This link is for something else")
    .waitFor();
  await window.getByRole("button", { name: "Record a call" }).click();
  await window
    .getByLabel("Call link")
    .fill(`http://127.0.0.1:${server.address().port}/call`);
  await window.getByRole("button", { name: "Join and record" }).click();
  await window.getByText("LISTENING TO THE CALL").waitFor();
  assert.equal(app.windows().length, 2);
  await window.waitForTimeout(6000);
  await window.getByRole("button", { name: "Leave & save" }).click();
  await window
    .getByRole("heading", { name: /^Local test page call/ })
    .waitFor({ timeout: 30000 });
  const [item] = await window.evaluate(() => window.voices.list());
  assert.ok(
    item.duration > 4 && item.duration < 9,
    `duration ${item.duration}`,
  );
  const loudest = Math.max(...item.peaks);
  assert.ok(loudest > 0.2, `the tone was not captured (peak ${loudest})`);
  assert.equal(app.windows().length, 1);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({ duration: item.duration, loudest, title: item.title }),
  );
} finally {
  await app.close();
  server.close();
  rmSync(data, { recursive: true, force: true });
}
