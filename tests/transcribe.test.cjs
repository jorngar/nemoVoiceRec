const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { header, RATE } = require("../electron/importer.cjs");
const { transcribeRecording, applyTranscript } = require("../electron/transcribe.cjs");

// 12 minutes of quiet noise: three pieces.
function recording() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voices-transcribe-"));
  const samples = Buffer.alloc(12 * 60 * RATE * 2);
  for (let i = 0; i < samples.length; i += 2) samples.writeInt16LE(((i * 7919) % 400) - 200, i);
  const source = path.join(dir, "a.wav");
  fs.writeFileSync(source, Buffer.concat([header(samples.length), samples]));
  return { source, cache: path.join(dir, "cache") };
}
// A stand-in engine: one word per utterance, two speakers.
const engine = (runs) => async (args) => {
  runs.push(args);
  if (args[0] === "diarize")
    return "SPEAKER a 1 0.000 360.000 <NA> <NA> speaker_1 <NA> <NA>\nSPEAKER a 1 360.000 360.000 <NA> <NA> speaker_2 <NA> <NA>\n";
  const out = args[args.indexOf("--output-dir") + 1];
  fs.mkdirSync(out, { recursive: true });
  for (const name of fs.readdirSync(args[1]).filter((n) => n.endsWith(".wav")))
    fs.writeFileSync(path.join(out, name.replace(/\.wav$/, ".json")), JSON.stringify({ words: [{ word: "hello", start: 1, end: 1.4 }], languages: ["en-US"] }));
  return "";
};

test("a cancelled transcription goes on from its finished pieces", async () => {
  const { source, cache } = recording();
  const runs = [],
    reports = [];
  let cancelled = false;
  const options = { source, cache, language: "auto", modelPath: "/m.gguf", isCancelled: () => cancelled, report: (r) => reports.push(r) };
  const slow = engine(runs);
  await assert.rejects(
    transcribeRecording({
      ...options,
      run: async (args) => {
        const result = await slow(args);
        if (runs.length === 2) cancelled = true; // the language, then the first piece
        return result;
      },
    }),
    /cancelled/,
  );
  const before = runs.length;
  cancelled = false;
  const result = await transcribeRecording({ ...options, run: engine(runs) });
  const again = runs.slice(before);
  assert.ok(!again.some((a) => a.includes("auto")), "the language isn't detected again");
  assert.equal(again.filter((a) => a[0] === "transcribe").length, 2, "only the other two pieces");
  const speakers = again.at(-1);
  assert.equal(speakers[0], "diarize");
  assert.equal(speakers[speakers.indexOf("--preset") + 1], "v3-offline");
  assert.equal(result.language, "en-US");
  assert.equal(result.detected, true);
  assert.equal(reports.at(-1).message, "Identifying speakers…");
  assert.ok(!fs.existsSync(path.join(cache, "piece")));
  const item = applyTranscript({ id: "x", title: "Kept", speakers: { speaker_1: "Ana" } }, result);
  assert.deepEqual([item.title, item.speakers.speaker_1, item.speakers.speaker_2], ["Kept", "Ana", "Speaker 2"]);
});
