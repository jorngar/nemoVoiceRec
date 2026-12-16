// Checks Kilo Code end to end in the real app: with no agent on the computer, the Summary tab
// offers Install Kilo Code; it downloads the real package (checked against the npm
// registry's SHA-512) into Voices' own folder, then a summary of a made-up recording is
// written with Kilo's free models, and Kilo's saved session is gone afterwards. Kilo's own
// files go to a scratch folder. Needs the internet; run `npm run build` first.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const data = path.resolve(".runtime/kilo-smoke");
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(path.join(data, "recordings"), { recursive: true });
const kiloHome = path.join(data, "kilo-home");
const kiloEnv = {
  XDG_DATA_HOME: path.join(kiloHome, "data"),
  XDG_CONFIG_HOME: path.join(kiloHome, "config"),
  XDG_CACHE_HOME: path.join(kiloHome, "cache"),
  XDG_STATE_HOME: path.join(kiloHome, "state"),
};
fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ agent: "kilo" }));
fs.writeFileSync(path.join(data, "recordings/smoke-1.wav"), Buffer.alloc(44));
fs.writeFileSync(
  path.join(data, "recordings/smoke-1.json"),
  JSON.stringify({
    id: "smoke-1",
    title: "Launch check-in",
    createdAt: new Date().toISOString(),
    duration: 40,
    peaks: Array(240).fill(0.02),
    favorite: false,
    deleted: false,
    transcribed: true,
    speakers: { speaker_1: "Ana", speaker_2: "Ben" },
    turns: [
      { start: 0, end: 8, speaker: "speaker_1", text: "The build is ready, so the launch moves to Friday." },
      { start: 8, end: 16, speaker: "speaker_2", text: "Then I'll brief the sales team on Thursday." },
      { start: 16, end: 24, speaker: "speaker_1", text: "Good. Let's confirm with legal by Wednesday." },
    ],
  }),
);
const app = await electron.launch({
  args: [".", "--production"],
  // A PATH without any Kilo, so Voices offers to install it.
  env: { ...process.env, ...kiloEnv, VOICES_DATA_DIR: data, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  timeout: 30000,
});
try {
  const win = await app.firstWindow();
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  await win.getByRole("heading", { name: "Launch check-in" }).waitFor();
  await win.getByRole("button", { name: /^Summary/ }).click();
  const install = win.getByRole("button", { name: "Install Kilo Code" });
  await install.waitFor();
  await win.locator(".summary-panel").screenshot({ path: path.join(data, "before-install.png") });
  const started = Date.now();
  await install.click();
  await win.getByRole("status").filter({ hasText: /Installing Kilo Code|Checking Kilo Code/ }).first().waitFor();
  // Installed: the install area goes away (a failure shows Try again with the reason).
  const area = win.locator(".summary-panel .agent-install");
  const retry = win.getByRole("button", { name: "Try again" });
  for (let i = 0; i < 600 && (await area.count()) && !(await retry.count()); i++)
    await new Promise((r) => setTimeout(r, 500));
  if (await retry.count()) throw new Error(`install failed: ${await area.textContent()}`);
  assert.equal(await area.count(), 0, "install finished");
  const write = win.getByRole("button", { name: /with Kilo Code$/ });
  const installed = fs.readdirSync(path.join(data, "tools/kilo"));
  console.log(`installed Kilo Code ${installed.join(", ")} in ${Math.round((Date.now() - started) / 1000)} s`);
  const settings = JSON.parse(fs.readFileSync(path.join(data, "settings.json"), "utf8"));
  assert.match(settings.agentPaths.kilo, /tools\/kilo\/\d+\.\d+\.\d+\/bin\/kilo$/);
  await write.click();
  const note = win.locator(".summary-panel .markdown, .summary-panel article, .summary-panel h3").first();
  await win.getByText("· Kilo Code").waitFor({ timeout: 300000 });
  await win.locator(".summary-panel").screenshot({ path: path.join(data, "summary.png") });
  const saved = JSON.parse(fs.readFileSync(path.join(data, "recordings/smoke-1.json"), "utf8"));
  assert.equal(saved.summary.agent, "Kilo Code");
  assert.ok(saved.summary.text.length > 40, saved.summary.text);
  assert.match(saved.summary.text, /Friday/i);
  console.log("summary by Kilo's free model:\n" + saved.summary.text.slice(0, 500));
  const sessions = execFileSync(settings.agentPaths.kilo, ["session", "list", "--format", "json"], {
    env: { ...process.env, ...kiloEnv },
  }).toString();
  assert.ok(!/ses_/.test(sessions), `sessions left: ${sessions.slice(0, 300)}`);
  console.log("Kilo's saved session was deleted");
  assert.deepEqual(errors, []);
  void note;
} finally {
  await app.close();
}
console.log("kilo smoke: ok");
