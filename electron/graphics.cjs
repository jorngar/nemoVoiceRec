// On some Windows PCs Chromium can't draw: Voices shows a white window under its menu bar and
// closes ("GPU process isn't usable. Goodbye.", exit code -2147483645). One reported cause is
// that the GPU process's sandbox (an AppContainer) can't read the app's files in a per-user
// install; the installer grants that access (build/installer.nsh). If a start still fails,
// Voices steps down one level: 1 runs the GPU process without its sandbox (pages and call
// windows keep theirs), 2 also draws in software, 3 draws in software inside the main process,
// with no separate GPU process at all.
// A start fails when the GPU process ends while Voices starts (Voices then restarts at once),
// or when the app dies before its window has been up for 10 seconds (the next start steps
// down). The level is kept in graphics.json for this app version only, so an update tries
// the normal settings again.
const fs = require("node:fs");
const path = require("node:path");

const LEVELS = [
  { name: "normal", switches: [], software: false },
  {
    name: "GPU process without its sandbox",
    switches: ["disable-gpu-sandbox"],
    software: false,
  },
  {
    name: "software drawing",
    switches: ["disable-gpu-sandbox"],
    software: true,
  },
  {
    name: "software drawing in the main process",
    switches: ["disable-gpu-sandbox", "in-process-gpu"],
    software: true,
  },
];
const SAFEST = LEVELS.length - 1;

// The saved level, and whether the last start never finished.
function readGraphics(file, version) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved.version !== version || !Number.isInteger(saved.level))
      return { level: 0, unfinished: false };
    return {
      level: Math.min(Math.max(saved.level, 0), SAFEST),
      unfinished: saved.starting === true,
    };
  } catch {
    return { level: 0, unfinished: false };
  }
}

function saveGraphics(file, version, level, starting) {
  fs.writeFileSync(
    file,
    JSON.stringify({ version, level, starting, savedAt: new Date().toISOString() }),
  );
}

// The level to start at: one step safer after a start that never finished.
function startLevel({ level, unfinished }) {
  return unfinished ? Math.min(level + 1, SAFEST) : level;
}

// Must run before the app is ready.
function applyLevel(app, level) {
  for (const name of LEVELS[level].switches) app.commandLine.appendSwitch(name);
  if (LEVELS[level].software) app.disableHardwareAcceleration();
}

// The GPU process ended on its own (not on quit, and not killed from outside).
const gpuFailed = (details) =>
  details.type === "GPU" && !["clean-exit", "killed"].includes(details.reason);

// Shader caches are rebuilt on demand; stale ones are another reported cause of the crash.
function clearGpuCaches(directories) {
  for (const directory of directories)
    for (const name of [
      "GPUCache",
      "ShaderCache",
      "GrShaderCache",
      "GraphiteDawnCache",
      "DawnGraphiteCache",
      "DawnWebGPUCache",
    ])
      try {
        fs.rmSync(path.join(directory, name), { recursive: true, force: true });
      } catch {
        // Still open in a process that is ending; it is only a cache.
      }
}

// A small local log of how the app started and which of its processes ended: versions,
// graphics settings and exit codes, never recordings, transcripts or names. Over 256 KB the
// log moves to voices.old.log and starts again.
function logger(file, limit = 256 * 1024) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return (line) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > limit)
        fs.renameSync(file, file.replace(/\.log$/, ".old.log"));
      fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // Logging must never stop the app.
    }
  };
}

module.exports = {
  LEVELS,
  SAFEST,
  readGraphics,
  saveGraphics,
  startLevel,
  applyLevel,
  gpuFailed,
  clearGpuCaches,
  logger,
};
