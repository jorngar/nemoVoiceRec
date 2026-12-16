// Checks the Speakers tab in the real desktop app without a real Odoo or model: a stand-in
// agent suggests names, and a local stand-in for Odoo 19 (JSON-2) has one "Ana" and no
// "Ben". Suggestions are used, the sync is reviewed and applied, and the requests Odoo
// received and the links kept with the recording are checked. Run `npm run build` first.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const data = path.resolve(".runtime/speakers-smoke");
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(path.join(data, "recordings"), { recursive: true });
// The stand-in agent answers like a harness asked for names.
const agent = path.join(data, "fake-agent");
fs.writeFileSync(
  agent,
  `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' '{"speakers":[{"label":"Speaker 1","name":"Ana","confidence":"high","evidence":"[00:00:06] Speaker 1: Sure, thanks Ben."},{"label":"Speaker 2","name":"Ben","confidence":"high","evidence":"[00:00:00] Speaker 2: this is Ben from sales"},{"label":"Speaker 3","name":null,"confidence":"low","evidence":null}]}'\n`,
  { mode: 0o755 },
);
fs.writeFileSync(
  path.join(data, "settings.json"),
  JSON.stringify({ agent: "claude", agentPaths: { claude: agent } }),
);
const n = 16000 * 30,
  wav = Buffer.alloc(44 + n * 2);
wav.write("RIFF");
wav.writeUInt32LE(36 + n * 2, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(16000, 24);
wav.writeUInt32LE(32000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(n * 2, 40);
fs.writeFileSync(path.join(data, "recordings/smoke-1.wav"), wav);
fs.writeFileSync(
  path.join(data, "recordings/smoke-1.json"),
  JSON.stringify({
    id: "smoke-1",
    title: "Launch check-in",
    createdAt: new Date().toISOString(),
    duration: 30,
    peaks: Array(240).fill(0.02),
    favorite: false,
    deleted: false,
    transcribed: true,
    speakers: { speaker_1: "Speaker 1", speaker_2: "Speaker 2", speaker_3: "Speaker 3" },
    turns: [
      { start: 0, end: 6, speaker: "speaker_2", text: "Morning, this is Ben from sales. Ana, launch status?" },
      { start: 6, end: 14, speaker: "speaker_1", text: "Sure, thanks Ben. The build is ready." },
      { start: 14, end: 20, speaker: "speaker_3", text: "I can chase legal today." },
    ],
    summary: { text: "## Overview\nThe team checks the launch.\n## Key points\n- Build ready", language: "en-US", createdAt: new Date().toISOString(), speakers: {} },
    notes: { actions: { text: "## Action items\n- **Ana (Speaker 1)** — Finish the build (due: Friday) [00:00:06]\n- **Speaker 3** — Chase legal", language: "en-US", createdAt: new Date().toISOString(), speakers: {} } },
  }),
);
// Odoo 19 stand-in.
const calls = [];
const people = [
  { id: 5, name: "Ana", email: "ana@acme.com", phone: false, function: "Engineer", commercial_company_name: "Acme" },
  { id: 3, name: "Ana Pereira", email: false, phone: false, function: false, commercial_company_name: false },
];
const odoo = http
  .createServer((request, response) => {
    let raw = "";
    request.on("data", (c) => (raw += c));
    request.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      calls.push({ url: request.url, body, auth: request.headers.authorization });
      const send = (status, value) =>
        response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      if (request.headers.authorization !== "bearer odoo-key") return send(401, { message: "Invalid apikey" });
      if (request.url.endsWith("/context_get")) return send(200, {});
      if (request.url.endsWith("/res.partner/search_read")) {
        const wanted = body.domain[0][2].toLowerCase();
        return send(200, people.filter((p) => p.name.toLowerCase().includes(wanted)));
      }
      if (request.url.endsWith("/res.partner/create")) return send(200, [42]);
      if (request.url.endsWith("/res.partner/message_post")) return send(200, [900]);
      send(404, {});
    });
  })
  .listen(0, "127.0.0.1");
await new Promise((resolve) => odoo.once("listening", resolve));
const app = await electron.launch({
  args: [".", "--production"],
  env: { ...process.env, VOICES_DATA_DIR: data },
  timeout: 30000,
});
try {
  const window = await app.firstWindow();
  const errors = [];
  window.on("pageerror", (e) => errors.push(e.message));
  await window.evaluate(
    (url) => window.voices.saveConnection({ kind: "odoo", name: "Test Odoo", url, database: "acme", secret: "odoo-key" }),
    `http://127.0.0.1:${odoo.address().port}`,
  );
  await window.getByRole("heading", { name: "Launch check-in" }).waitFor();
  await window.getByRole("button", { name: /^Speakers/ }).click();
  await window.getByRole("button", { name: /^Suggest names/ }).click();
  await window.getByText("Sounds like").first().waitFor();
  assert.equal(await window.locator(".name-suggestion").count(), 2);
  await window.locator(".speakers-panel").screenshot({ path: path.join(data, "..", "speakers-smoke-names.png") });
  await window.getByRole("button", { name: "Use all suggestions" }).click();
  await window.getByRole("textbox", { name: "Name for speaker 1" }).and(window.locator('[value="Ana"]')).waitFor();
  await window.getByRole("button", { name: "Sync with Odoo" }).click();
  const ana = window.getByRole("radiogroup", { name: "Odoo contact for Ana" });
  await ana.getByText("Same name").waitFor();
  assert.ok(await ana.getByRole("radio", { name: /^Ana\b.*Same name/ }).isChecked());
  const ben = window.getByRole("radiogroup", { name: "Odoo contact for Ben" });
  assert.ok(await ben.getByRole("radio", { name: /Create a new contact/ }).isChecked());
  await window.getByText("Give this voice a name above").waitFor();
  const draft = await window.getByRole("textbox", { name: "Note for Ana" }).inputValue();
  assert.match(draft, /Conversation “Launch check-in”/);
  assert.match(draft, /Summary\nThe team checks the launch\./);
  assert.match(draft, /Action items\n- Ana \(Speaker 1\) — Finish the build/);
  assert.ok(!draft.includes("Chase legal"));
  await window.getByRole("textbox", { name: "Note for Ben" }).fill("Ben runs sales. <b>Follow up</b> Friday.");
  await window.locator(".odoo-sync").screenshot({ path: path.join(data, "..", "speakers-smoke-review.png") });
  await window.getByRole("button", { name: "Add to Odoo" }).click();
  await window.getByText("Created Ben and logged the note.").waitFor();
  await window.getByText("Linked to Ana and logged the note.").waitFor();
  const posted = calls.filter((c) => c.url.endsWith("/message_post"));
  assert.deepEqual(posted.map((c) => c.body.ids), [[5], [42]]);
  for (const c of posted) {
    assert.equal(c.body.subtype_xmlid, "mail.mt_note");
    assert.equal(c.body.message_type, "comment");
    assert.equal(c.body.body_is_html, true);
  }
  assert.equal(posted[1].body.body, "<p>Ben runs sales. &lt;b&gt;Follow up&lt;/b&gt; Friday.</p>");
  assert.deepEqual(calls.find((c) => c.url.endsWith("/create")).body, { vals_list: [{ name: "Ben" }] });
  const saved = JSON.parse(fs.readFileSync(path.join(data, "recordings/smoke-1.json"), "utf8"));
  assert.deepEqual(
    Object.fromEntries(Object.entries(saved.odoo.contacts).map(([s, c]) => [s, [c.id, c.name, !!c.noted]])),
    { speaker_1: [5, "Ana", true], speaker_2: [42, "Ben", true] },
  );
  assert.deepEqual(saved.speakers, { speaker_1: "Ana", speaker_2: "Ben", speaker_3: "Speaker 3" });
  await window.getByRole("button", { name: "Close" }).click();
  await window.getByRole("button", { name: "Open Ana in Odoo" }).waitFor();
  // A second sync starts from the links.
  await window.getByRole("button", { name: "Sync with Odoo" }).click();
  await window.getByRole("radiogroup", { name: "Odoo contact for Ben" }).getByText("Linked before").waitFor();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ odooRequests: calls.length, notes: posted.length, links: saved.odoo.contacts }));
} finally {
  await app.close();
  odoo.close();
  fs.rmSync(data, { recursive: true, force: true });
}
