// Transcription is installed from inside Voices (Install transcription), not bundled with
// the app: NVIDIA's NeMo-Speech.cpp engine (its official release build for this platform),
// the Nemotron 3 Diarization speaker model, and the two speech-to-text models, Parakeet TDT
// v3 (English and 24 other European languages) and Nemotron 3.5 ASR (language detection and
// the rest), about 1.5 GB in all. Everything is checked: the engine archive and the speaker
// model against the SHA-256 values pinned here, the speech-to-text models against the size and
// SHA-256 of the engine's model index (pinned here too), and then once more by the engine's
// `pull`. Voices downloads all of them itself: on Windows the engine's own download breaks
// when the model folder's path has a space (it starts curl with _wspawnv, which doesn't quote
// arguments, so curl writes the model to its output and the file is never there).
const { execFile, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ENGINE_VERSION = "0.3.1";
// macOS: the Apple Silicon Metal build. Windows: the x64 CPU build, which needs no GPU driver
// or SDK (Windows on ARM runs it under emulation; NVIDIA publishes no ARM CPU build).
const linuxFile = (file) =>
  /^(bin\/nemo-speech|lib\/[^/]+\.so[.\d]*|share\/.+)$/.test(file);
const ENGINES = {
  "darwin-arm64": {
    archive: `nemo-speech-${ENGINE_VERSION}-macos-aarch64-metal.tar.gz`,
    sha256: "97f776f7dfb2c17c591105b1fab5125908ce7ac235d8d34fe0193e47595df326",
    keep: (file) => /^(bin\/nemo-speech|lib\/[^/]+\.dylib|share\/.+)$/.test(file),
  },
  "win32-x64": {
    archive: `nemo-speech-${ENGINE_VERSION}-windows-x86_64-cpu.zip`,
    sha256: "18b422adc6866fcc0778c6505a5ea0bd5d4e10e4916cde6b8687b63ac25ae3c8",
    keep: (file) => /^(bin\/[^/]+\.(exe|dll)|share\/.+)$/i.test(file),
  },
  // The Ubuntu app and the web server (see server/). CPU builds, which run on any VPS.
  "linux-x64": {
    archive: `nemo-speech-${ENGINE_VERSION}-linux-x86_64-cpu.tar.gz`,
    sha256: "3613e32436ed8a760b6faafdb70121c53fe2a39341df33182fd946685d712e68",
    keep: linuxFile,
  },
  "linux-arm64": {
    archive: `nemo-speech-${ENGINE_VERSION}-linux-aarch64-cpu.tar.gz`,
    sha256: "8d419001d733b0bda8611b38be3f4db13df2efe01d7f56c9be75f140877afdb5",
    keep: linuxFile,
  },
};
const engineURL = (archive) =>
  `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v${ENGINE_VERSION}/${archive}`;
const SPEAKER_MODEL = {
  name: "Nemotron 3 Diarization",
  file: "Nemotron-3-Diarization.q8_0.gguf",
  url: "https://huggingface.co/nvidia/Nemotron-3-Diarization/resolve/f667ed73aee57d40cc39428eb768b4fd87a0a29e/Nemotron-3-Diarization.q8_0.gguf",
  sha256: "08456d9e22cd9a323c0364d98375f3746d6e68507ebb705cd46438c534c7a3a1",
  size: 107012128,
};
// Where engine ${ENGINE_VERSION}'s `pull` keeps them (repository/revision/file), with the size and
// SHA-256 from its model index (share/nemo-speech/model-index.json).
const SPEECH_MODELS = [
  {
    alias: "parakeet-tdt",
    name: "Parakeet TDT v3",
    file: "nvidia/parakeet-tdt-0.6b-v3/541d1f99c6b0c3cd0b11a95167540bb8edefd82b/parakeet-tdt-0.6b-v3.q8_0.gguf",
    size: 713975456,
    sha256: "e3880d0aaaaf2c308ea2c35016b2b895c423eb3fda924c1b463d1c19b7f4d32e",
  },
  {
    alias: "nemotron-3.5",
    name: "Nemotron 3.5 ASR",
    file: "nvidia/nemotron-3.5-asr-streaming-0.6b/1c8deaecc64b91f034d73e08dd8b64625eb3395d/nemotron-3.5-asr-streaming-0.6b.q8_0.gguf",
    size: 741548352,
    sha256: "a5c435f294eea8f88ce68dd27b8c3bfea7f777cb2fbba04fcd30eaa555f429ae",
  },
];
// The Hugging Face address of a model kept at repository/revision/file.
function modelURL(model) {
  const [owner, repository, revision, ...name] = model.file.split("/");
  return `https://huggingface.co/${owner}/${repository}/resolve/${revision}/${name.join("/")}`;
}
const platformKey = (platform = process.platform, arch = process.arch) =>
  platform === "win32"
    ? "win32-x64"
    : platform === "linux"
      ? `linux-${arch === "arm64" ? "arm64" : "x64"}`
      : "darwin-arm64";
const engineProgram = (engineDir, platform = process.platform) =>
  path.join(engineDir, "bin", platform === "win32" ? "nemo-speech.exe" : "nemo-speech");

const UNITS = { KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 };
// "[model] downloading nvidia/parakeet-tdt-0.6b-v3@541d1f99c6b0 (asr, 680.9 MiB)" → bytes
function downloadSize(text) {
  const match = /downloading .*\(\w+, ([\d.]+) (KiB|MiB|GiB)\)/.exec(text);
  return match ? Math.round(Number(match[1]) * UNITS[match[2]]) : null;
}
function partialBytes(directory) {
  let total = 0;
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".partial"))
        try {
          total += fs.statSync(full).size;
        } catch {}
    }
  };
  walk(directory);
  return total;
}
function problem(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const all = lines.join(" ");
  if (/resolve host|Could not connect|Couldn't connect|timed out|Network is unreachable|getaddrinfo|ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed/i.test(all))
    return "This computer seems to be offline.";
  if (/No space left|ENOSPC|disk full/i.test(all))
    return "There isn't enough free disk space (about 1.5 GB is needed).";
  return lines.at(-1)?.slice(0, 300) || "The download stopped.";
}

// What is installed, without downloading anything.
function installed(paths, platform = process.platform) {
  const exists = (file) => fs.existsSync(file);
  const stamp = path.join(paths.engineDir, "VERSION");
  let engine = exists(paths.engine);
  if (engine && paths.engine === engineProgram(paths.engineDir, platform) && exists(stamp))
    engine = fs.readFileSync(stamp, "utf8").startsWith(ENGINE_VERSION);
  let speaker = false;
  try {
    speaker = fs.statSync(paths.speakerModel).size > 0;
  } catch {}
  const models = SPEECH_MODELS.every(
    (m) => exists(path.join(paths.modelDir, m.file)) && exists(path.join(paths.modelDir, `${m.file}.verified`)),
  );
  return { engine, speaker, models, all: engine && speaker && models };
}

// paths: { engineDir, engine, speakerModel, modelDir }. States: checking, missing,
// installing {step, steps, name, done, total, verifying}, installed, failed {error}.
function speechSetup({
  paths,
  platform = process.platform,
  onChange = () => {},
  fetchImpl = fetch,
  spawnImpl = spawn,
  engines = ENGINES,
  speakerModel = SPEAKER_MODEL,
  engineURLFor = engineURL,
  models = SPEECH_MODELS,
  modelURLFor = modelURL,
}) {
  let state = { state: "checking" },
    running = null,
    child = null,
    aborter = null,
    stopped = false;
  const set = (next) => {
    state = next;
    onChange(state);
  };
  const steps = 2 + SPEECH_MODELS.length;
  const progress = (step, name, done, total, verifying = false) =>
    set({ state: "installing", step, steps, name, done, total, verifying });

  // Downloads url to file, reporting progress, and keeps it only if its SHA-256 matches. When the
  // size is known, an unfinished download of the same file goes on where it stopped.
  async function download(url, file, sha256, step, name, expectedSize) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const partial = `${file}.partial`;
    let hash = crypto.createHash("sha256"),
      done = 0;
    if (expectedSize && fs.existsSync(partial) && fs.statSync(partial).size <= expectedSize)
      for await (const chunk of fs.createReadStream(partial)) {
        hash.update(chunk);
        done += chunk.length;
      }
    if (stopped) throw new Error("Cancelled.");
    if (!expectedSize || done < expectedSize) {
      aborter = new AbortController();
      const response = await fetchImpl(url, {
        signal: aborter.signal,
        ...(done ? { headers: { Range: `bytes=${done}-` } } : {}),
      });
      if (!response.ok) throw new Error(`The download failed (${response.status}).`);
      if (done && response.status !== 206) {
        // The server sent the whole file instead of the rest.
        hash = crypto.createHash("sha256");
        done = 0;
      }
      const total = expectedSize || done + (Number(response.headers.get("content-length")) || 0);
      const out = fs.createWriteStream(partial, { flags: done ? "a" : "w" });
      let last = 0;
      try {
        for await (const chunk of response.body) {
          hash.update(chunk);
          done += chunk.length;
          if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
          if (Date.now() - last > 250) {
            last = Date.now();
            progress(step, name, done, total || done);
          }
        }
      } finally {
        await new Promise((r) => out.end(r));
        aborter = null;
      }
    }
    progress(step, name, done, expectedSize || done, true);
    if (hash.digest("hex") !== sha256) {
      fs.rmSync(partial, { force: true });
      throw new Error(`${name} didn't match its checksum, so it wasn't installed. Try again.`);
    }
    fs.renameSync(partial, file);
    // The engine's note for its own unfinished download of this file, if it started one.
    fs.rmSync(`${partial}.revision`, { force: true });
  }
  function tar(args) {
    return new Promise((resolve, reject) =>
      execFile("tar", args, { windowsHide: true }, (error) => (error ? reject(error) : resolve())),
    );
  }
  async function installEngine() {
    const engine = engines[platformKey(platform)];
    const downloads = path.join(path.dirname(paths.engineDir), "downloads");
    const archive = path.join(downloads, engine.archive);
    await download(engineURLFor(engine.archive), archive, engine.sha256, 1, "the speech engine");
    const unpacked = path.join(downloads, "unpacked");
    fs.rmSync(unpacked, { recursive: true, force: true });
    fs.mkdirSync(unpacked, { recursive: true });
    // bsdtar (macOS, Windows 10 and later) reads both .tar.gz and .zip.
    await tar(["-xf", archive, "-C", unpacked]);
    const [root] = fs.readdirSync(unpacked).map((name) => path.join(unpacked, name));
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [path.relative(root, full).split(path.sep).join("/")];
      });
    fs.rmSync(paths.engineDir, { recursive: true, force: true });
    for (const file of walk(root))
      if (engine.keep(file)) {
        fs.mkdirSync(path.dirname(path.join(paths.engineDir, file)), { recursive: true });
        // Library version links stay links, as in the release.
        fs.cpSync(path.join(root, file), path.join(paths.engineDir, file), { verbatimSymlinks: true });
      }
    fs.writeFileSync(path.join(paths.engineDir, "VERSION"), `${ENGINE_VERSION} ${engine.sha256}\n`);
    fs.rmSync(downloads, { recursive: true, force: true });
  }
  function pull(model, step) {
    return new Promise((resolve, reject) => {
      let output = "",
        total = null,
        verifying = false;
      const report = () =>
        total &&
        progress(step, model.name, verifying ? total : Math.min(total, partialBytes(paths.modelDir)), total, verifying);
      child = spawnImpl(paths.engine, ["pull", model.alias], {
        env: { ...process.env, NEMO_SPEECH_MODEL_DIR: paths.modelDir, NO_COLOR: "1" },
        windowsHide: true,
      });
      const timer = setInterval(report, 500);
      const read = (chunk) => {
        output = (output + chunk).slice(-8000);
        if (!total && (total = downloadSize(output))) report();
        if (!verifying && /verifying/.test(output)) {
          verifying = true;
          report();
        }
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.on("error", (error) => {
        clearInterval(timer);
        child = null;
        reject(error);
      });
      child.on("close", (code) => {
        clearInterval(timer);
        child = null;
        if (code === 0) resolve();
        else reject(new Error(stopped ? "Cancelled." : problem(output)));
      });
    });
  }
  function check() {
    if (running) return state;
    set(installed(paths, platform).all ? { state: "installed" } : { state: "missing" });
    return state;
  }
  // Installs what is missing; one run at a time.
  function install() {
    if (installed(paths, platform).all) {
      set({ state: "installed" });
      return Promise.resolve();
    }
    running ||= (async () => {
      stopped = false;
      try {
        const have = installed(paths, platform);
        if (!have.engine) await installEngine();
        if (!have.speaker)
          await download(speakerModel.url, paths.speakerModel, speakerModel.sha256, 2, speakerModel.name, speakerModel.size);
        fs.mkdirSync(paths.modelDir, { recursive: true });
        for (const [index, model] of models.entries()) {
          const file = path.join(paths.modelDir, model.file);
          if (!fs.existsSync(file)) await download(modelURLFor(model), file, model.sha256, index + 3, model.name, model.size);
          // With the file in place, the engine only checks it against its index and marks it
          // verified; it downloads nothing.
          progress(index + 3, model.name, model.size, model.size, true);
          await pull(model, index + 3);
        }
        set({ state: "installed" });
      } catch (error) {
        const cancelled = stopped || error.name === "AbortError";
        set(cancelled ? { state: "missing" } : { state: "failed", error: problem(error.message || error) });
        throw cancelled ? new Error("Cancelled.") : error;
      } finally {
        running = null;
      }
    })();
    return running;
  }
  function stop() {
    stopped = true;
    aborter?.abort();
    child?.kill();
  }
  return { check, install, stop, state: () => state };
}

module.exports = {
  ENGINE_VERSION,
  modelURL,
  ENGINES,
  SPEAKER_MODEL,
  SPEECH_MODELS,
  platformKey,
  engineProgram,
  downloadSize,
  installed,
  speechSetup,
};
