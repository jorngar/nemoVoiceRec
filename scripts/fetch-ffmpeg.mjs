// Downloads the FFmpeg build bundled with the desktop app: `node scripts/fetch-ffmpeg.mjs
// [--win|--mac]` (default: this computer's platform). Imports the system converter cannot
// read (all imports on Windows; MKV, WebM and WMA on macOS) are converted with it.
// Static builds from the ffmpeg-static project (GPL-3.0): x64 for Windows (Windows on ARM
// runs it under emulation) and arm64 for macOS. Each build's README (with the exact source
// commit) and LICENSE are shipped next to the binary.
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import path from "node:path";

const RELEASE = "b6.1.1";
const BASE = `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}`;
const windows = process.argv.includes("--win")
  ? true
  : process.argv.includes("--mac")
    ? false
    : process.platform === "win32";
const platform = windows ? "win32-x64" : "darwin-arm64";
const target = path.resolve(".runtime/ffmpeg", platform);
const binary = path.join(target, windows ? "ffmpeg.exe" : "ffmpeg");

async function get(url) {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`Download failed (${response.status}): ${url}`);
  return response;
}

if (existsSync(binary) && statSync(binary).size > 1e6) {
  console.log(
    `FFmpeg already present: ${path.relative(process.cwd(), binary)}`,
  );
} else {
  mkdirSync(target, { recursive: true });
  const partial = `${binary}.partial`;
  await pipeline(
    Readable.fromWeb((await get(`${BASE}/ffmpeg-${platform}.gz`)).body),
    createGunzip(),
    createWriteStream(partial),
  );
  chmodSync(partial, 0o755);
  renameSync(partial, binary);
  for (const [name, file] of [
    [`${platform}.README`, "README.txt"],
    [`${platform}.LICENSE`, "LICENSE.txt"],
  ])
    writeFileSync(
      path.join(target, file),
      await (await get(`${BASE}/${name}`)).text(),
    );
  console.log(
    `Downloaded FFmpeg ${RELEASE} (${(statSync(binary).size / 1e6).toFixed(1)} MB) to ${path.relative(process.cwd(), binary)}`,
  );
}
