// Downloads the FFmpeg build bundled with the desktop app: `node scripts/fetch-ffmpeg.mjs
// [--win|--mac|--linux]` (default: this computer's platform). Imports the system converter
// cannot read (all imports on Windows and Linux; MKV, WebM and WMA on macOS) are converted
// with it. Static builds from the ffmpeg-static project (GPL-3.0): x64 for Windows (Windows on
// ARM runs it under emulation), arm64 for macOS, and both for Linux. Each build's README (with
// the exact source commit) and LICENSE are shipped next to the binary.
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
const BUILDS = {
  "--win": ["win32-x64"],
  "--mac": ["darwin-arm64"],
  "--linux": ["linux-x64", "linux-arm64"],
};
const asked = Object.keys(BUILDS).find((flag) => process.argv.includes(flag));
const here = {
  win32: BUILDS["--win"],
  linux: [`linux-${process.arch === "arm64" ? "arm64" : "x64"}`],
};
const platforms = BUILDS[asked] || here[process.platform] || BUILDS["--mac"];

async function get(url) {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`Download failed (${response.status}): ${url}`);
  return response;
}

for (const platform of platforms) {
  const target = path.resolve(".runtime/ffmpeg", platform);
  const binary = path.join(target, platform.startsWith("win32") ? "ffmpeg.exe" : "ffmpeg");
  if (existsSync(binary) && statSync(binary).size > 1e6) {
    console.log(
      `FFmpeg already present: ${path.relative(process.cwd(), binary)}`,
    );
  } else {
    mkdirSync(target, { recursive: true });
    // The binary comes last: once it is there, nothing is downloaded again.
    for (const [name, file] of [
      [`${platform}.README`, "README.txt"],
      [`${platform}.LICENSE`, "LICENSE.txt"],
    ])
      writeFileSync(
        path.join(target, file),
        await (await get(`${BASE}/${name}`)).text(),
      );
    const partial = `${binary}.partial`;
    await pipeline(
      Readable.fromWeb((await get(`${BASE}/ffmpeg-${platform}.gz`)).body),
      createGunzip(),
      createWriteStream(partial),
    );
    chmodSync(partial, 0o755);
    renameSync(partial, binary);
    console.log(
      `Downloaded FFmpeg ${RELEASE} (${(statSync(binary).size / 1e6).toFixed(1)} MB) to ${path.relative(process.cwd(), binary)}`,
    );
  }
}
