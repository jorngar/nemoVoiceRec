// Installs Kilo Code for people who don't have it, without Node.js: Voices downloads the
// official build for this computer (the npm package @kilocode/cli-<platform>), checks it
// against the SHA-512 the npm registry publishes for it, and unpacks it into Voices' own
// folder. Nothing else on the computer changes. Its free models need no account.
const { execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const REGISTRY = "https://registry.npmjs.org";
// Windows on ARM gets its own build; Intel Macs aren't a Voices target.
function kiloPackage(platform = process.platform, arch = process.arch) {
  if (platform === "darwin") return `@kilocode/cli-darwin-${arch === "x64" ? "x64" : "arm64"}`;
  if (platform === "win32") return `@kilocode/cli-windows-${arch === "arm64" ? "arm64" : "x64"}`;
  return `@kilocode/cli-linux-${arch === "arm64" ? "arm64" : "x64"}`;
}
const kiloProgram = (dir, platform = process.platform) =>
  path.join(dir, "bin", platform === "win32" ? "kilo.exe" : "kilo");

// onProgress({ done, total, verifying }); resolves to the program's path.
async function installKilo({
  directory,
  platform = process.platform,
  arch = process.arch,
  onProgress = () => {},
  fetchImpl = fetch,
  registry = REGISTRY,
  signal,
}) {
  const name = kiloPackage(platform, arch);
  const metaResponse = await fetchImpl(`${registry}/${name.replace("/", "%2f")}/latest`, { signal });
  if (!metaResponse.ok) throw new Error(`Couldn't find Kilo Code's download (${metaResponse.status}).`);
  const meta = await metaResponse.json();
  const [algorithm, expected] = String(meta.dist?.integrity || "").split("-");
  if (algorithm !== "sha512" || !expected || !/^\d+\.\d+\.\d+$/.test(meta.version || ""))
    throw new Error("Kilo Code's download has no checksum, so it wasn't installed.");
  const response = await fetchImpl(meta.dist.tarball, { signal });
  if (!response.ok) throw new Error(`The download failed (${response.status}).`);
  const total = Number(response.headers.get("content-length")) || 0;
  fs.mkdirSync(directory, { recursive: true });
  const archive = path.join(directory, `kilo-${meta.version}.tgz.partial`);
  const hash = crypto.createHash("sha512");
  const out = fs.createWriteStream(archive);
  let done = 0,
    last = 0;
  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      done += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      if (Date.now() - last > 250) {
        last = Date.now();
        onProgress({ done, total: total || done });
      }
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  onProgress({ done, total: total || done, verifying: true });
  if (hash.digest("base64") !== expected) {
    fs.rmSync(archive, { force: true });
    throw new Error("Kilo Code's download didn't match its checksum, so it wasn't installed. Try again.");
  }
  const unpacked = path.join(directory, "unpacked");
  fs.rmSync(unpacked, { recursive: true, force: true });
  fs.mkdirSync(unpacked, { recursive: true });
  await new Promise((resolve, reject) =>
    execFile("tar", ["-xzf", archive, "-C", unpacked], { windowsHide: true }, (error) =>
      error ? reject(error) : resolve(),
    ),
  );
  const target = path.join(directory, meta.version);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.cpSync(path.join(unpacked, "package", "bin"), path.join(target, "bin"), { recursive: true });
  fs.rmSync(unpacked, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  const program = kiloProgram(target, platform);
  if (!fs.existsSync(program)) throw new Error("Kilo Code's download didn't contain the program.");
  if (platform !== "win32") fs.chmodSync(program, 0o755);
  // Older versions Voices installed before are no longer needed.
  for (const entry of fs.readdirSync(directory))
    if (entry !== meta.version && /^\d+\.\d+\.\d+$/.test(entry))
      fs.rmSync(path.join(directory, entry), { recursive: true, force: true });
  return { program, version: meta.version };
}

module.exports = { kiloPackage, kiloProgram, installKilo };
