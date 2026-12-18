const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const speech = require("../electron/speech.cjs");

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "voices-speech-"));
const sha = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
// A stand-in release archive: an engine whose `pull` behaves like NeMo-Speech.cpp's (it
// announces the size, grows a .partial file, verifies, keeps the model with a .verified mark).
// delay: seconds between the four pieces of each model's download.
function fakeRelease({ pullFails = false, delay = "0.15" } = {}) {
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
${pullFails ? 'echo "curl: (6) Could not resolve host: huggingface.co" >&2; exit 1' : ""}
m="$NEMO_SPEECH_MODEL_DIR/$f"
mkdir -p "$(dirname "$m")"
echo "[model] downloading $2@abc (asr, 0.5 MiB)" >&2
for i in 1 2 3 4; do head -c 131072 /dev/zero >> "$m.partial"; sleep ${delay}; done
echo "[model] verifying size and SHA-256..." >&2
mv "$m.partial" "$m"; touch "$m.verified"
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
async function serve(files) {
  const hits = [];
  const server = http.createServer((request, response) => {
    hits.push(request.url);
    const body = files[request.url];
    if (!body) return response.writeHead(404).end();
    response.writeHead(200, { "Content-Length": body.length }).end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => server.close(r)) };
}
function setupFor(base, { engineBody, speakerBody, speakerSha, onChange } = {}) {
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
  });
  return { setup, paths };
}

test("one button installs the engine, the speaker model and both speech models, with progress", async (t) => {
  // Each model takes 1.6 s, so progress (reported every 0.5 s) is seen mid-download even on a
  // slow machine.
  const engineBody = fakeRelease({ delay: "0.4" }),
    speakerBody = crypto.randomBytes(300000);
  const server = await serve({ "/engine.tar.gz": engineBody, "/speaker.gguf": speakerBody });
  t.after(server.close);
  const seen = [];
  const { setup, paths } = setupFor(server.base, { engineBody, speakerBody, onChange: (s) => seen.push(s) });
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
  for (const m of speech.SPEECH_MODELS) assert.ok(fs.existsSync(path.join(paths.modelDir, `${m.file}.verified`)));
  assert.equal(speech.installed(paths, "darwin").all, true);
  // Installed: nothing is downloaded again.
  const before = server.hits.length;
  await setup.install();
  assert.equal(server.hits.length, before);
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
  const engineBody = fakeRelease({ delay: "1" }),
    speakerBody = crypto.randomBytes(1000);
  const server = await serve({ "/engine.tar.gz": engineBody, "/speaker.gguf": speakerBody });
  t.after(server.close);
  let cancelled = false;
  const { setup } = setupFor(server.base, {
    engineBody,
    speakerBody,
    onChange: (s) => {
      if (s.state === "installing" && s.step === 3 && !cancelled) {
        cancelled = true;
        setTimeout(() => setup.stop(), 100);
      }
    },
  });
  await assert.rejects(setup.install(), /Cancelled/);
  assert.equal(setup.state().state, "missing");
});
