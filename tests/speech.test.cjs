const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const speech = require("../electron/speech.cjs");

// With a space, as in C:\Users\Jane Doe: on Windows the engine's own download fails there.
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices speech-"));
const sha = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
// A stand-in release archive: an engine whose `pull`, like NeMo-Speech.cpp's, finds a model
// that is already in place, checks it and marks it verified. It refuses to download: Voices
// downloads the models itself.
// delay: seconds the check takes.
function fakeRelease({ delay = "0.15" } = {}) {
  const dir = temp(),
    root = path.join(dir, "nemo-speech-0.3.1-macos-aarch64-metal");
  for (const sub of ["bin", "lib", "include", "share/licenses"]) fs.mkdirSync(path.join(root, sub), { recursive: true });
  const cases = speech.SPEECH_MODELS.map((m) => `  ${m.alias}) f="${m.file}" ;;`).join("\n");
  fs.writeFileSync(
    path.join(root, "bin/nemo-speech"),
    `#!/bin/sh
[ "$1" = pull ] || exit 2
case "$2" in
${cases}
  *) exit 3 ;;
esac
m="$NEMO_SPEECH_MODEL_DIR/$f"
[ -f "$m" ] || { echo "the engine was left to download $2" >&2; exit 9; }
sleep ${delay}
touch "$m.verified"
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(root, "lib/libfake.0.dylib"), "lib");
  fs.symlinkSync("libfake.0.dylib", path.join(root, "lib/libfake.dylib"));
  fs.writeFileSync(path.join(root, "include/fake.h"), "header");
  fs.writeFileSync(path.join(root, "share/licenses/LICENSE"), "Apache-2.0");
  const archive = path.join(dir, "engine.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", dir, path.basename(root)]);
  return fs.readFileSync(archive);
}
const modelBodies = () => Object.fromEntries(speech.SPEECH_MODELS.map((m) => [m.alias, crypto.randomBytes(524288)]));
// slow: milliseconds between the four pieces of each response. ranges: answers "Range: bytes=N-".
async function serve(files, { slow = 0, ranges = true } = {}) {
  const hits = [];
  const server = http.createServer(async (request, response) => {
    const range = ranges && /^bytes=(\d+)-$/.exec(request.headers.range || "");
    hits.push(range ? `${request.url} from ${range[1]}` : request.url);
    let body = files[request.url];
    if (!body) return response.writeHead(404).end();
    if (range) body = body.subarray(Number(range[1]));
    response.writeHead(range ? 206 : 200, { "Content-Length": body.length });
    if (!slow) return response.end(body);
    const piece = Math.ceil(body.length / 4);
    for (let i = 0; i < body.length && !response.destroyed; i += piece) {
      response.write(body.subarray(i, i + piece));
      await new Promise((r) => setTimeout(r, slow));
    }
    response.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => server.close(r)) };
}
const modelFiles = (bodies) => Object.fromEntries(Object.entries(bodies).map(([alias, body]) => [`/models/${alias}`, body]));
function setupFor(base, { engineBody, speakerBody, speakerSha, bodies = modelBodies(), onChange } = {}) {
  const dir = temp();
  const engineDir = path.join(dir, "speech", speech.ENGINE_VERSION);
  const paths = {
    engineDir,
    engine: speech.engineProgram(engineDir, "darwin"),
    speakerModel: path.join(dir, "models", speech.SPEAKER_MODEL.file),
    modelDir: path.join(dir, "models"),
  };
  const setup = speech.speechSetup({
    paths,
    platform: "darwin",
    onChange,
    engines: { "darwin-arm64": { ...speech.ENGINES["darwin-arm64"], archive: "engine.tar.gz", sha256: sha(engineBody) } },
    engineURLFor: (archive) => `${base}/${archive}`,
    speakerModel: { ...speech.SPEAKER_MODEL, url: `${base}/speaker.gguf`, sha256: speakerSha || sha(speakerBody), size: speakerBody.length },
    models: speech.SPEECH_MODELS.map((m) => ({ ...m, size: bodies[m.alias].length, sha256: sha(bodies[m.alias]) })),
    modelURLFor: (m) => `${base}/models/${m.alias}`,
  });
  return { setup, paths };
}

test("the speech models' addresses are their pinned Hugging Face revisions", () => {
  assert.deepEqual(
    speech.SPEECH_MODELS.map((m) => speech.modelURL(m)),
    [
      "https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/resolve/541d1f99c6b0c3cd0b11a95167540bb8edefd82b/parakeet-tdt-0.6b-v3.q8_0.gguf",
      "https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b/resolve/1c8deaecc64b91f034d73e08dd8b64625eb3395d/nemotron-3.5-asr-streaming-0.6b.q8_0.gguf",
    ],
  );
});

test("one button installs the engine, the speaker model and both speech models, with progress", async (t) => {
  const engineBody = fakeRelease(),
    speakerBody = crypto.randomBytes(300000),
    bodies = modelBodies();
  // Each model arrives in four pieces 0.3 s apart, so progress is seen mid-download.
  const server = await serve({ "/engine.tar.gz": engineBody, "/speaker.gguf": speakerBody, ...modelFiles(bodies) }, { slow: 300 });
  t.after(server.close);
  const seen = [];
  const { setup, paths } = setupFor(server.base, { engineBody, speakerBody, bodies, onChange: (s) => seen.push(s) });
  assert.equal(setup.check().state, "missing");
  await setup.install();
  assert.equal(setup.state().state, "installed");
  const steps = seen.filter((s) => s.state === "installing");
  assert.deepEqual([...new Set(steps.map((s) => s.step))], [1, 2, 3, 4]);
  assert.deepEqual(
    [...new Set(steps.map((s) => s.name))],
    ["the speech engine", "Nemotron 3 Diarization", "Parakeet TDT v3", "Nemotron 3.5 ASR"],
  );
  assert.ok(steps.some((s) => s.step >= 3 && s.done > 0 && s.done < s.total), "progress while downloading a model");
  // Only what runs is kept; library links stay links; the download is gone.
  assert.ok(fs.existsSync(paths.engine));
  assert.equal(fs.readlinkSync(path.join(paths.engineDir, "lib/libfake.dylib")), "libfake.0.dylib");
  assert.ok(fs.existsSync(path.join(paths.engineDir, "share/licenses/LICENSE")));
  assert.ok(!fs.existsSync(path.join(paths.engineDir, "include")));
  assert.match(fs.readFileSync(path.join(paths.engineDir, "VERSION"), "utf8"), /^0\.3\.1 /);
  assert.ok(!fs.existsSync(path.join(path.dirname(paths.engineDir), "downloads")));
  assert.deepEqual(fs.readFileSync(paths.speakerModel), speakerBody);
  // Voices downloaded the models (the stand-in engine refuses to), and the engine marked them.
  for (const m of speech.SPEECH_MODELS) {
    assert.deepEqual(fs.readFileSync(path.join(paths.modelDir, m.file)), bodies[m.alias]);
    assert.ok(fs.existsSync(path.join(paths.modelDir, `${m.file}.verified`)));
  }
  assert.equal(speech.installed(paths, "darwin").all, true);
  // Installed: nothing is downloaded again.
  const before = server.hits.length;
  await setup.install();
  assert.equal(server.hits.length, before);
});

test("an unfinished model download goes on where it stopped", async (t) => {
  for (const ranges of [true, false]) {
    const engineBody = fakeRelease(),
      speakerBody = crypto.randomBytes(1000),
      bodies = modelBodies();
    const server = await serve({ "/engine.tar.gz": engineBody, "/speaker.gguf": speakerBody, ...modelFiles(bodies) }, { ranges });
    t.after(server.close);
    const { setup, paths } = setupFor(server.base, { engineBody, speakerBody, bodies });
    const [first] = speech.SPEECH_MODELS;
    const file = path.join(paths.modelDir, first.file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.partial`, bodies[first.alias].subarray(0, 200000));
    fs.writeFileSync(`${file}.partial.revision`, "left by the engine\n");
    await setup.install();
    assert.ok(server.hits.includes(ranges ? `/models/${first.alias} from 200000` : `/models/${first.alias}`));
    assert.deepEqual(fs.readFileSync(file), bodies[first.alias], ranges ? "the rest was added" : "the whole file came again");
    assert.ok(!fs.existsSync(`${file}.partial`) && !fs.existsSync(`${file}.partial.revision`));
    assert.equal(setup.state().state, "installed");
  }
});

test("a file that doesn't match its checksum is not installed, and a retry fetches only what's missing", async (t) => {
  const engineBody = fakeRelease(),
    speakerBody = crypto.randomBytes(1000);
  const server = await serve({ "/engine.tar.gz": engineBody, "/speaker.gguf": speakerBody });
  t.after(server.close);
  const { setup, paths } = setupFor(server.base, { engineBody, speakerBody, speakerSha: "0".repeat(64) });
  await assert.rejects(setup.install(), /didn't match its checksum/);
  assert.equal(setup.state().state, "failed");
  assert.ok(!fs.existsSync(paths.speakerModel) && !fs.existsSync(`${paths.speakerModel}.partial`));
  assert.ok(fs.existsSync(paths.engine), "the engine stays installed");
});

test("offline, it says so", async () => {
  const engineBody = fakeRelease(),
    speakerBody = Buffer.from("x");
  const server = await serve({});
  await server.close();
  const { setup } = setupFor(server.base, { engineBody, speakerBody });
  await assert.rejects(setup.install());
  assert.deepEqual(setup.state(), { state: "failed", error: "This computer seems to be offline." });
});

test("cancel stops the download and leaves transcription not installed", async (t) => {
  const engineBody = fakeRelease(),
    speakerBody = crypto.randomBytes(1000),
    bodies = modelBodies();
  const server = await serve({ "/engine.tar.gz": engineBody, "/speaker.gguf": speakerBody, ...modelFiles(bodies) }, { slow: 300 });
  t.after(server.close);
  let cancelled = false;
  const { setup, paths } = setupFor(server.base, {
    engineBody,
    speakerBody,
    bodies,
    onChange: (s) => {
      if (s.state === "installing" && s.step === 3 && !cancelled) {
        cancelled = true;
        setTimeout(() => setup.stop(), 100);
      }
    },
  });
  await assert.rejects(setup.install(), /Cancelled/);
  assert.equal(setup.state().state, "missing");
  assert.ok(!fs.existsSync(path.join(paths.modelDir, speech.SPEECH_MODELS[0].file)), "no half model is installed");
});
