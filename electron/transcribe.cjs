// Turns a recording (16 kHz mono WAV) into a transcript with speakers. Used by the desktop
// app and by the web server; each brings its own way of running the engine (`run`).
// Speech is recognized in ~5-minute pieces (Parakeet attends over its whole input, so one
// pass over hours of audio is what overheats a laptop). Text is reported as each piece
// finishes, and finished pieces are cached so a cancelled run resumes where it stopped.
// Speakers are identified in one streaming pass so labels stay consistent across the file.
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { RATE } = require("./importer.cjs");
const { planChunks, writeUtterances } = require("./chunks.cjs");
const { validLanguage, recognizer } = require("./language.cjs");
const { normalizeTranscript, parseRTTM } = require("./transcript.cjs");

const readJSON = async (target) => JSON.parse(await fs.readFile(target, "utf8"));
async function writeJSON(target, value) {
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value));
  await fs.rename(temp, target);
}
// Recognizes one piece as a batch of ~15-second utterances (one model load per batch) and
// returns its words on the recording's timeline plus any languages the model reported.
async function recognize(run, source, chunk, args, directory) {
  const utterances = await writeUtterances(source, chunk, directory);
  const out = path.join(directory, "out");
  await run([
    "transcribe",
    directory,
    ...args,
    // Warm-up only helps live streaming latency; skipping it halves start-up for
    // batch runs (Nemotron 3.5: 43 s → 22 s, identical output).
    "--no-warmup",
    "--format",
    "json",
    "--output-dir",
    out,
  ]);
  const words = [],
    languages = [];
  for (const utterance of utterances) {
    const result = await readJSON(path.join(out, `${utterance.name}.json`));
    if (!Array.isArray(result.words))
      throw new Error(
        "The speech engine returned an unsupported transcript format. Update NeMo-Speech.cpp.",
      );
    languages.push(...(result.languages || []));
    const offset = utterance.start / RATE;
    for (const w of result.words)
      words.push({
        ...w,
        start: Number(w.start) + offset,
        end: Number(w.end) + offset,
      });
  }
  return { words, languages };
}
// run(args, timeoutMs) runs the engine and resolves to its output. coolDown() may wait
// between pieces. report({ message, done, total, turns }) says how far it is.
async function transcribeRecording({
  source,
  cache,
  language: wanted,
  modelPath,
  run,
  coolDown = async () => {},
  isCancelled = () => false,
  report = () => {},
}) {
  const next = async () => {
    await coolDown();
    if (isCancelled()) throw new Error("Transcription cancelled.");
  };
  const piece = path.join(cache, "piece");
  await fs.mkdir(cache, { recursive: true });
  try {
    const chunks = await planChunks(source);
    const total = chunks.at(-1).end / RATE;
    // Automatic: identify the language once from 45 s of speech, then pass it
    // explicitly to every piece (per-piece detection drops words and can flip languages).
    let language = validLanguage(wanted) ? wanted : "auto";
    const detected = language === "auto";
    if (detected) {
      const saved = path.join(cache, "language.json");
      language = (await readJSON(saved).catch(() => null))?.language;
      if (!language) {
        await next();
        report({ message: "Detecting language…", done: 0, total });
        const first = chunks[0],
          length = Math.min(45 * RATE, first.end - first.start),
          start =
            first.start + Math.floor((first.end - first.start - length) / 2);
        const { languages } = await recognize(
          run,
          source,
          { start, end: start + length },
          ["--model", "nemotron-3.5", "--language", "auto"],
          piece,
        );
        const votes = {};
        for (const code of languages) votes[code] = (votes[code] || 0) + 1;
        const winner = Object.keys(votes).sort((x, y) => votes[y] - votes[x])[0];
        language = validLanguage(winner) ? winner : "auto";
        await writeJSON(saved, { language });
      }
    }
    const words = [];
    for (const chunk of chunks) {
      await next();
      const saved = path.join(
        cache,
        `asr2-${language}-${chunk.start}-${chunk.end}.json`,
      );
      let found = await readJSON(saved).catch(() => null);
      if (!found) {
        report({ message: "Transcribing…", done: chunk.start / RATE, total });
        found = (await recognize(run, source, chunk, recognizer(language), piece))
          .words;
        await writeJSON(saved, found);
      }
      words.push(...found);
      report({
        message: "Transcribing…",
        done: chunk.end / RATE,
        total,
        turns: normalizeTranscript({ words }, []),
      });
    }
    await next();
    report({ message: "Identifying speakers…", done: total, total });
    // The engine's default is made for live captions: one second at a time, reading the last
    // half minute again at each step. This preset takes 21 seconds at a time with the same
    // bounded memory. On NVIDIA's AMI sample it is 11 times faster and no less accurate
    // (23.7% against 25.2% diarization error).
    const rttm = await run(
      ["diarize", source, "--model", modelPath, "--preset", "v3-offline", "--format", "rttm"],
      Math.max(30 * 60, total) * 1000,
    );
    const activity = parseRTTM(rttm);
    return {
      turns: normalizeTranscript({ words }, activity),
      activity,
      language: language === "auto" ? undefined : language,
      detected,
    };
  } finally {
    await fs.rm(piece, { recursive: true, force: true });
  }
}
// Puts a transcript on its recording, naming voices that have no name yet.
function applyTranscript(item, { turns, activity, language, detected }) {
  item.turns = turns;
  item.activity = activity;
  item.transcribed = true;
  item.language = language;
  item.languageDetected = detected;
  item.speakers = item.speakers || {};
  for (const t of turns)
    if (!item.speakers[t.speaker])
      item.speakers[t.speaker] =
        t.speaker === "overlap"
          ? "Overlapping voices"
          : t.speaker === "unknown"
            ? "Unassigned"
            : `Speaker ${t.speaker.replace("speaker_", "")}`;
  return item;
}
module.exports = { transcribeRecording, applyTranscript };
