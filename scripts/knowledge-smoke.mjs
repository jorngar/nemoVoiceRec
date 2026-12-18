// Checks "Add to knowledge base" in the real desktop app: a stand-in agent proposes the pages,
// a throwaway vault is written, and the main process's own checks refuse what the window must
// not do (a folder that isn't a vault, pages outside it, hidden folders, an edited page).
// Never touches a real vault. Run `npm run build` first.
import { _electron as electron } from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const data = path.resolve(".runtime/knowledge-smoke");
const vault = path.join(data, "Company");
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(path.join(data, "recordings"), { recursive: true });
const put = (relative, text) => {
  fs.mkdirSync(path.dirname(path.join(vault, relative)), { recursive: true });
  fs.writeFileSync(path.join(vault, relative), text);
};
put(".obsidian/app.json", "{}");
put("wiki/entities/dana.md", "---\ntags: [entity, person]\nupdated: 2026-04-14\n---\n\n# Dana\n\n## What is known\n\nCollaborator.\n\n## Related\n- [[sam]]\n");
put("wiki/entities/sam.md", "# Sam\n");
put("wiki/index.md", "# Wiki Index\n\n## Sources\n");
put("wiki/log.md", "# Log\n\n## 2026-04-28 | first\n- Created: x\n");
const outside = path.join(data, "outside");
fs.mkdirSync(outside);
fs.symlinkSync(outside, path.join(vault, "linked"));
// The stand-in agent: reads the prompt, keeps it, answers like a harness asked for the plan.
const answer = `<body>
## Summary
[[Sam]] and [[Dana]] planned the lab's first runs at [[Helix Materials Lab]].
## Action items
- [ ] **Sam** — send 20 candidates (due: 2027-01-30) [00:00:05]
</body>
{"title": "Lab first runs", "description": "Helix runs once three candidates hold up", "tags": ["meeting", "lab"],
 "entities": [
  {"name": "Dana", "type": "person", "page": null, "speaker": "Speaker 2", "role": "Materials expert", "facts": ["Approves every experiment. [00:00:05]"], "related": ["Helix Materials Lab"]},
  {"name": "Helix Materials Lab", "type": "organization", "page": null, "speaker": null, "role": "Partner lab in Singapore", "facts": ["Charges per run. [00:00:10]"], "related": ["Dana"]}
 ]}`;
fs.writeFileSync(path.join(data, "answer.txt"), answer);
const agent = path.join(data, "fake-agent");
fs.writeFileSync(agent, `#!/bin/sh\ncat > "${data}/prompt.txt"\ncat "${data}/answer.txt"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ agent: "claude", agentPaths: { claude: agent }, vaultPath: vault }));
const n = 16000 * 20,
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
fs.writeFileSync(path.join(data, "recordings/kb-1.wav"), wav);
fs.writeFileSync(
  path.join(data, "recordings/kb-1.json"),
  JSON.stringify({
    id: "kb-1",
    title: "Lab check-in",
    createdAt: "2026-12-16T03:00:00.000Z",
    duration: 20,
    peaks: Array(160).fill(0.02),
    favorite: false,
    deleted: false,
    transcribed: true,
    language: "en-US",
    speakers: { speaker_1: "Sam", speaker_2: "Dana" },
    turns: [
      { start: 0, end: 5, speaker: "speaker_1", text: "Dana, every experiment goes to you first." },
      { start: 5, end: 10, speaker: "speaker_2", text: "Fine. Helix charges per run, remember." },
    ],
  }),
);

const app = await electron.launch({ args: [".", "--production"], env: { ...process.env, VOICES_DATA_DIR: data } });
try {
  const window = await app.firstWindow();
  await window.getByText("Lab check-in").first().click();
  await window.getByRole("button", { name: "Summary", exact: true }).first().click();
  await window.getByRole("tab", { name: "Knowledge base" }).click();
  await window.locator(".kb-vault", { hasText: "Company" }).waitFor();
  await window.getByRole("button", { name: "Add to knowledge base with Claude Code" }).click();
  await window.locator(".kb-review").waitFor({ timeout: 30000 });
  const prompt = fs.readFileSync(path.join(data, "prompt.txt"), "utf8");
  assert.match(prompt, /<page id="p\d" title="Dana" kind="entity">/, "Dana's page went to the agent");
  assert.doesNotMatch(prompt, /\.obsidian|linked/, "nothing hidden or outside the vault is read");
  await window.getByRole("button", { name: "Add to vault" }).click();
  await window.locator(".kb-done").waitFor();
  const read = (relative) => fs.readFileSync(path.join(vault, relative), "utf8");
  assert.match(read("wiki/entities/dana.md"), /Collaborator\.\n\n## Meetings\n- 2026-12-16 · \[\[lab-first-runs-2026-12-16\|Lab first runs 2026-12-16\]\]\n  - Approves every experiment\./);
  assert.match(read("wiki/entities/helix-materials-lab.md"), /entity_type: organization/);
  assert.match(read("wiki/sources/lab-first-runs-2026-12-16.md"), /\[\[sam\|Sam\]\] and \[\[dana\|Dana\]\] planned/);
  assert.ok(fs.existsSync(path.join(vault, "raw/meetings/lab-first-runs-2026-12-16-transcript.md")));
  assert.match(read("wiki/log.md"), /## 2026-12-16 \| meeting-ingest/);
  const saved = JSON.parse(fs.readFileSync(path.join(data, "recordings/kb-1.json"), "utf8"));
  assert.equal(saved.knowledge.meeting, "wiki/sources/lab-first-runs-2026-12-16.md");

  // The main process's own checks, asked directly as a compromised window would.
  const refused = await window.evaluate(async () => {
    const v = window.voices;
    const tries = {
      notAVault: () => v.useVault("/"),
      outside: () => v.vaultWrite("linked/x.md", "x", null),
      parent: () => v.vaultRead("../settings.json"),
      hidden: () => v.vaultWrite(".obsidian/plugins/evil/main.md", "x", null),
      script: () => v.vaultWrite("wiki/run.js", "x", null),
      edited: () => v.vaultWrite("wiki/entities/sam.md", "x", "not what is there"),
      exists: () => v.vaultWrite("wiki/entities/sam.md", "x", null),
    };
    const out = {};
    for (const [name, attempt] of Object.entries(tries))
      out[name] = await attempt().then(() => "allowed", (e) => String(e.message).replace(/^.*Error: /, ""));
    return out;
  });
  for (const [name, result] of Object.entries(refused)) assert.notEqual(result, "allowed", name);
  assert.equal(fs.readdirSync(outside).length, 0, "nothing was written outside the vault");
  assert.equal(read("wiki/entities/sam.md"), "# Sam\n");
  console.log("Knowledge smoke passed.", refused);
} finally {
  await app.close();
}
