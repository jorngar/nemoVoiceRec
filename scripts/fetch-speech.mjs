// Installs transcription for development, exactly as the app's Install transcription does
// (electron/speech.cjs, everything checked by SHA-256): NVIDIA's NeMo-Speech.cpp release
// build into .runtime/engine/<version>, the Nemotron 3 Diarization speaker model into
// .runtime/models, and the two speech-to-text models into .runtime/model-cache/models.
// About 1.5 GB, all under .runtime/ (untracked).
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { ENGINE_VERSION, SPEAKER_MODEL, engineProgram, speechSetup } = require("../electron/speech.cjs");
const engineDir = path.resolve(".runtime/engine", ENGINE_VERSION);
let last = "";
const setup = speechSetup({
  paths: {
    engineDir,
    engine: engineProgram(engineDir),
    speakerModel: path.resolve(".runtime/models", SPEAKER_MODEL.file),
    modelDir: path.resolve(".runtime/model-cache/models"),
  },
  onChange: (s) => {
    const line =
      s.state === "installing"
        ? `${s.step}/${s.steps} ${s.name}: ${s.verifying ? "checking" : `${Math.floor((100 * s.done) / (s.total || 1))}%`}`
        : s.state;
    if (line !== last && (s.state !== "installing" || /: (checking|\d*0%)$/.test(line))) console.log(line);
    last = line;
  },
});
await setup.install();
console.log(`Transcription ready for development: ${path.relative(process.cwd(), engineDir)}`);
