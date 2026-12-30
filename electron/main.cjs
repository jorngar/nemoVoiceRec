const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  session,
  systemPreferences,
  Menu,
  protocol,
  powerMonitor,
  desktopCapturer,
  safeStorage,
  shell,
} = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawnBackground } = require("./background.cjs");
const { Readable } = require("node:stream");
const { importAudio } = require("./importer.cjs");
const { transcribeRecording, applyTranscript } = require("./transcribe.cjs");
const { LANGUAGES, validLanguage } = require("./language.cjs");
const {
  buildPrompt,
  buildNamesPrompt,
  parseNames,
  WORKFLOWS,
} = require("./summary.cjs");
const {
  buildKnowledgePrompt,
  parseKnowledge,
  knowledgeRecord,
} = require("./knowledge.cjs");
const { knownVaults, vaultFiles, obsidianLink } = require("./vault.cjs");
const {
  AGENTS,
  agentPath,
  serverAgentPath,
  listAgents,
  currentAgent,
  runAgent,
} = require("./agents.cjs");
const {
  cleanServer,
  serverLabel,
  sshProgram,
  checkServer,
} = require("./remote.cjs");
const { readKey, ensureKey, addKeyWithPassword } = require("./keysetup.cjs");
const { installKilo } = require("./tools.cjs");
const {
  ENGINE_VERSION,
  SPEAKER_MODEL,
  engineProgram,
  speechSetup,
} = require("./speech.cjs");
const { meetingLink, allowedInCall } = require("./meeting.cjs");
const { AI_SERVICES, CONTACT, isUnited } = require("./united.cjs");
const { connectionStore } = require("./connections.cjs");
const { odooSync } = require("./odoosync.cjs");
const {
  LEVELS,
  SAFEST,
  readGraphics,
  saveGraphics,
  startLevel,
  applyLevel,
  gpuFailed,
  clearGpuCaches,
  logger,
} = require("./graphics.cjs");
// Recordings stream from disk (with Range support for seeking) instead of crossing IPC.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "voices-audio",
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
]);
const dev = !app.isPackaged && !process.argv.includes("--production");
// Library location: VOICES_DATA_DIR, else "dataDirectory" from location.json in the OS app-data
// folder (e.g. ~/Library/Application Support/Voices/location.json), else that folder itself.
// location.json lets a machine keep recordings and models on another drive without env vars:
//   { "dataDirectory": "/path/to/Voices", "modelDirectory": "/path/to/models" }
const location = (() => {
  try {
    return JSON.parse(
      require("node:fs").readFileSync(
        path.join(app.getPath("userData"), "location.json"),
        "utf8",
      ),
    );
  } catch {
    return {};
  }
})();
// Voices' own SSH key stays in the app-data folder on this computer's disk (ssh checks the
// key file's permissions), even when the library lives on another drive.
const sshKeyDirectory = path.join(
  process.env.VOICES_DATA_DIR || app.getPath("userData"),
  "ssh",
);
// Agents Voices installs itself (Kilo Code), on the same disk.
const toolsDirectory = path.join(
  process.env.VOICES_DATA_DIR || app.getPath("userData"),
  "tools",
);
const dataDirectory =
  process.env.VOICES_DATA_DIR ||
  location.dataDirectory ||
  app.getPath("userData");
// Never silently recreate a library on the internal disk when its drive is disconnected.
if (!require("node:fs").existsSync(path.dirname(dataDirectory))) {
  dialog.showErrorBox(
    "Your Voices library isn't available",
    `Voices keeps recordings in ${dataDirectory}. Connect the drive that holds it and open Voices again.`,
  );
  app.exit(1);
}
require("node:fs").mkdirSync(dataDirectory, { recursive: true });
app.setPath("userData", dataDirectory);
app.setPath("sessionData", path.join(dataDirectory, "session"));
process.env.NEMO_SPEECH_MODEL_DIR ||=
  location.modelDirectory ||
  (app.isPackaged
    ? path.join(dataDirectory, "models")
    : path.resolve(".runtime/model-cache/models"));
// Transcription, installed on request (Install transcription; see speech.cjs).
const speech = speechSetup({
  paths: speechPaths(),
  onChange: (state) => win?.webContents.send("speech:state", state),
});
// Graphics settings (see graphics.cjs) and the local log, before the app is ready.
const logFile = path.join(dataDirectory, "logs", "voices.log");
const log = logger(logFile);
const graphicsFile = path.join(dataDirectory, "graphics.json");
const savedGraphics = readGraphics(graphicsFile, app.getVersion());
const graphicsLevel = startLevel(savedGraphics);
const stillFailing = savedGraphics.unfinished && savedGraphics.level === SAFEST;
if (graphicsLevel !== savedGraphics.level)
  clearGpuCaches([dataDirectory, path.join(dataDirectory, "session")]);
saveGraphics(graphicsFile, app.getVersion(), graphicsLevel, true);
applyLevel(app, graphicsLevel);
const startedAt = Date.now();
log(
  `Voices ${app.getVersion()} (Electron ${process.versions.electron}) on ${process.platform} ${require("node:os").release()} ${process.arch}; graphics: ${LEVELS[graphicsLevel].name}${savedGraphics.unfinished ? " (the last start didn't finish)" : ""}`,
);
// The start counts as finished once the window has been up for 10 seconds, or when Voices
// quits normally before that.
let startFinished = false;
const finishStart = (how) => {
  if (startFinished) return;
  startFinished = true;
  saveGraphics(graphicsFile, app.getVersion(), graphicsLevel, false);
  log(how);
};
app.on("will-quit", () => finishStart("Quit"));
// A GPU process that fails while Voices starts (white window, then the app closes): save the
// next, safer level and restart at once. Never during a recording, call or transcription.
app.on("child-process-gone", (_event, details) => {
  log(
    `${details.type} process ended: ${details.reason}, exit code ${details.exitCode}${details.name ? ` (${details.name})` : ""}`,
  );
  if (
    !gpuFailed(details) ||
    Date.now() - startedAt > 30000 ||
    graphicsLevel === SAFEST ||
    recording ||
    busy ||
    call
  )
    return;
  startFinished = true;
  saveGraphics(graphicsFile, app.getVersion(), graphicsLevel + 1, false);
  clearGpuCaches([dataDirectory, path.join(dataDirectory, "session")]);
  log(`Restarting with graphics: ${LEVELS[graphicsLevel + 1].name}`);
  if (!process.env.VOICES_NO_RELAUNCH) app.relaunch();
  app.exit(0);
});
// Tools the user connects (Odoo, Strapi…): addresses in connections.json, each key encrypted
// by the operating system (safeStorage) and only ever decrypted here.
const connections = connectionStore({
  file: path.join(dataDirectory, "connections.json"),
  vault: {
    available: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== "linux" ||
        safeStorage.getSelectedStorageBackend() !== "basic_text"),
    encrypt: (text) => safeStorage.encryptString(text).toString("base64"),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, "base64")),
  },
});
let summaryProcess = null,
  summaryCancelled = false;
let win,
  activeProcess,
  busy = false,
  recording = false,
  cancelled = false;
const root = () => path.join(app.getPath("userData"), "recordings");
const validateId = (id) => {
  if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(id))
    throw new Error("Invalid recording");
  return id;
};
const file = (id, ext) => path.join(root(), `${validateId(id)}.${ext}`);
// FFmpeg for imports: VOICES_FFMPEG, else the copy bundled with the app (resources/ffmpeg),
// else the one scripts/fetch-ffmpeg.mjs downloaded for development, else one already
// installed on this computer.
function ffmpegPath() {
  if (process.env.VOICES_FFMPEG) return process.env.VOICES_FFMPEG;
  const name = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const platform =
    { win32: "win32-x64", linux: `linux-${process.arch}` }[process.platform] ||
    "darwin-arm64";
  return (
    [
      app.isPackaged
        ? path.join(process.resourcesPath, "ffmpeg", name)
        : path.resolve(".runtime/ffmpeg", platform, name),
      ...(process.platform === "win32"
        ? []
        : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map((dir) =>
            path.join(dir, name),
          )),
    ].find((candidate) => require("node:fs").existsSync(candidate)) || null
  );
}
// Where transcription is installed (see speech.cjs): the engine in the library folder, the
// models in the model folder (location.json can move it). Development uses the same layout
// under .runtime/ (scripts/setup-runtime.sh). VOICES_ENGINE and VOICES_MODEL override the
// engine and speaker model for development; there is no setting for users.
function speechPaths() {
  const engineDir = app.isPackaged
    ? path.join(dataDirectory, "speech", ENGINE_VERSION)
    : path.resolve(".runtime/engine", ENGINE_VERSION);
  return {
    engineDir,
    engine: process.env.VOICES_ENGINE || engineProgram(engineDir),
    speakerModel:
      process.env.VOICES_MODEL ||
      (app.isPackaged
        ? path.join(process.env.NEMO_SPEECH_MODEL_DIR, SPEAKER_MODEL.file)
        : path.resolve(".runtime/models", SPEAKER_MODEL.file)),
    modelDir: process.env.NEMO_SPEECH_MODEL_DIR,
  };
}
const defaults = () => ({
  enginePath: speechPaths().engine,
  modelPath: speechPaths().speakerModel,
  language: "auto",
  summaryLanguage: systemSummaryLanguage(),
  // What a new recording hears: this computer's sound (the people in an online call, in any
  // app) and the microphone, or the microphone alone.
  recordSource: "computer",
});
// Default summary language: the Mac's preferred language when it is one we list.
function systemSummaryLanguage() {
  const preferred = app.getPreferredSystemLanguages?.()[0] || "en-US";
  return (
    LANGUAGES.find((code) => code === preferred) ||
    LANGUAGES.find((code) => code.split("-")[0] === preferred.split("-")[0]) ||
    "en-US"
  );
}
async function settings() {
  let saved = {};
  try {
    saved = JSON.parse(
      await fs.readFile(
        path.join(app.getPath("userData"), "settings.json"),
        "utf8",
      ),
    );
  } catch {}
  const base = defaults();
  // The engine and model are always the bundled ones (older versions let people choose).
  const s = {
    ...base,
    ...saved,
    enginePath: base.enginePath,
    modelPath: base.modelPath,
  };
  // Which agent harnesses are installed is looked up each time, not saved.
  return {
    ...s,
    agent: currentAgent(s),
    agents: listAgents(s),
    sshAvailable: !!sshProgram(),
    voicesKey: readKey(sshKeyDirectory),
  };
}
async function saveSettings(changes) {
  const {
    agents,
    sshAvailable,
    voicesKey,
    enginePath,
    modelPath,
    ...next
  } = {
    ...(await settings()),
    ...changes,
  };
  await atomicWrite(
    path.join(app.getPath("userData"), "settings.json"),
    JSON.stringify(next),
  );
  return settings();
}
async function atomicWrite(destination, data) {
  const temp = destination + "." + require("node:crypto").randomUUID() + ".tmp";
  await fs.writeFile(temp, data);
  await fs.rename(temp, destination);
}
// The agent chosen in Settings, checked to be there and runnable: on this computer, or on
// the server set up in Settings (where the last check found it, or where the user said).
async function readyAgent() {
  const s = await settings();
  const agent = AGENTS[s.agent];
  if (s.agentRunsOn === "server") {
    let server;
    try {
      server = cleanServer(s.agentServer);
    } catch {
      throw new Error("Set up the server your agents run on in Settings.");
    }
    const binary = serverAgentPath(s, s.agent);
    if (!binary)
      throw new Error(
        `${agent.name} wasn't found on ${serverLabel(server)}. Check the connection in Settings, or enter where it is there.`,
      );
    return { s, agent, binary, server };
  }
  const binary = agentPath(s, s.agent);
  if (!binary)
    throw new Error(
      agent.installable
        ? `${agent.name} isn't installed yet. Click Install ${agent.name} in Settings.`
        : `${agent.name} isn't installed on this computer. Choose it, or another agent, in Settings.`,
    );
  await fs.access(binary, 1).catch(() => {
    throw new Error(
      `${agent.name} wasn't found at ${binary}. Choose it in Settings.`,
    );
  });
  return { s, agent, binary, server: null };
}
async function metadata(id) {
  return JSON.parse(await fs.readFile(file(id, "json"), "utf8"));
}
// The Mac's own thermal signal decides when to pause. "serious" is when macOS itself starts
// throttling; the engine waits (stopped, not killed) until the state drops again.
const tooHot = () =>
  process.platform === "darwin" &&
  ["serious", "critical"].includes(powerMonitor.getCurrentThermalState());
let paused = false,
  stage = "";
function onThermalChange() {
  if (!activeProcess) return;
  if (tooHot() && !paused) {
    paused = true;
    activeProcess.kill("SIGSTOP");
    win?.webContents.send("engine:progress", {
      message: "Pausing so your Mac can cool down…",
    });
  } else if (!tooHot() && paused) {
    paused = false;
    activeProcess.kill("SIGCONT");
    win?.webContents.send("engine:progress", { message: stage });
  }
}
async function coolDown() {
  while (tooHot() && !cancelled) {
    win?.webContents.send("engine:progress", {
      message: "Pausing so your Mac can cool down…",
    });
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
}
function stopEngine() {
  cancelled = true;
  activeProcess?.kill("SIGTERM");
  if (paused) activeProcess?.kill("SIGCONT");
}
// Runs nemo-speech at macOS background priority (efficiency cores, throttled I/O), the class
// Spotlight and Time Machine use. The timeout only counts time the engine was not paused.
function runEngine(binary, args, timeoutMs = 30 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    // A cancel that arrives between engine runs must not start the next one.
    if (cancelled) return reject(new Error("Transcription cancelled."));
    const child = spawnBackground(binary, args, {
      shell: false,
      env: { ...process.env, NO_COLOR: "1" },
    });
    activeProcess = child;
    paused = false;
    onThermalChange();
    let output = "",
      errors = "",
      running = 0;
    const timer = setInterval(() => {
      if (!paused && (running += 5000) > timeoutMs) child.kill("SIGTERM");
    }, 5000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 25e6) child.kill();
    });
    child.stderr.on("data", (chunk) => {
      errors = (errors + chunk).slice(-8000);
    });
    child.on("error", (error) => {
      clearInterval(timer);
      activeProcess = null;
      reject(error);
    });
    child.on("close", (code) => {
      clearInterval(timer);
      activeProcess = null;
      paused = false;
      code === 0
        ? resolve(output)
        : reject(
            new Error(
              code === null || cancelled
                ? "Transcription cancelled."
                : errors.slice(-2000) ||
                    "Speech engine failed. Check your model and runtime in Settings.",
            ),
          );
    });
  });
}
function handle(name, fn) {
  ipcMain.handle(name, async (event, ...args) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame
    )
      throw new Error("Untrusted sender");
    return fn(...args);
  });
}
// Converts a media file on disk into a new recording. Returns null when no converter on
// this computer can read it.
async function addImported(sourcePath, title) {
  const id = require("node:crypto").randomUUID();
  const prepared = await importAudio(sourcePath, file(id, "wav"), {
    ffmpegPath: ffmpegPath(),
  });
  if (!prepared) return null;
  const reject = (message) =>
    fs.rm(file(id, "wav"), { force: true }).then(() => {
      throw new Error(message);
    });
  if (prepared.duration > 8 * 3600)
    await reject(
      "Please split recordings longer than eight hours before importing.",
    );
  if (prepared.duration < 0.2)
    await reject("Record a little longer before saving.");
  const item = {
    id,
    title: String(title || "Imported audio").slice(0, 200),
    createdAt: new Date().toISOString(),
    duration: prepared.duration,
    peaks: prepared.peaks,
    favorite: false,
    deleted: false,
    turns: [],
    speakers: {},
  };
  await atomicWrite(file(id, "json"), JSON.stringify(item));
  return item;
}
// A call Voices has joined: its window, and the audio captured from it so far, which the
// main window records and sends here piece by piece so a long call never sits in memory
// and survives a crash of the window.
let call = null;
const callFile = (id) => path.join(root(), `${validateId(id)}.call.webm`);
// Sign-ins the user chose to keep for the call window live in this browser profile only.
const SIGNED_IN = "persist:voices-calls";
function openCall(link, service, signIn) {
  const id = require("node:crypto").randomUUID();
  const callWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    title: `Voices notetaker · ${service}`,
    webPreferences: {
      // A throwaway profile (a guest, nothing kept afterwards) unless the user asked to
      // sign in, in which case one profile is kept for calls. Never the user's own browser.
      partition: signIn ? SIGNED_IN : `call-${id}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const contents = callWindow.webContents;
  // The notetaker only listens: no microphone, camera, screen, notifications or location.
  contents.session.setPermissionRequestHandler((_c, _p, callback) =>
    callback(false),
  );
  contents.session.setPermissionCheckHandler(() => false);
  // Call services turn away browsers they do not recognise, so present as plain Chrome.
  contents.setUserAgent(
    contents
      .getUserAgent()
      .replace(/ (Electron|voices-recorder|Voices)\/\S+/g, ""),
  );
  // The user listens in their own call app; this window's sound is recorded, not played.
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const stay = (event, target) => {
    if (!allowedInCall(target, { allowLocal: !app.isPackaged, signIn }))
      event.preventDefault();
  };
  contents.on("will-navigate", stay);
  contents.on("will-redirect", stay);
  call = {
    id,
    window: callWindow,
    stream: require("node:fs").createWriteStream(callFile(id)),
    bytes: 0,
  };
  callWindow.on("closed", () => {
    if (call?.id !== id) return;
    call.window = null;
    win?.webContents.send("call:closed", id);
  });
  void callWindow.loadURL(link);
  return id;
}
async function closeCall() {
  const ended = call;
  call = null;
  if (!ended) return null;
  ended.window?.destroy();
  await new Promise((resolve) => ended.stream.end(resolve));
  return ended;
}
app.whenReady().then(async () => {
  await fs.mkdir(root(), { recursive: true });
  win = new BrowserWindow({
    width: 1260,
    height: 850,
    minWidth: 840,
    minHeight: 630,
    title: "Voices by United Consulting",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 20, y: 21 },
    backgroundColor: "#f8f8f7",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.on("did-finish-load", () => {
    log("Window loaded");
    log(`Transcription: ${speech.check().state}`);
    setTimeout(() => finishStart("Started"), 10000);
    if (stillFailing)
      dialog.showMessageBox(win, {
        type: "warning",
        message: "Voices had trouble starting",
        detail: `The last start didn't finish, even with the safest graphics settings. If it keeps happening, updating the graphics driver may help. Details are in ${logFile}`,
      });
  });
  win.webContents.on("did-fail-load", (_event, code, description) =>
    log(`Window failed to load: ${code} ${description}`),
  );
  win.webContents.on("render-process-gone", (_event, details) =>
    log(`Window process ended: ${details.reason}, exit code ${details.exitCode}`),
  );
  app
    .getGPUInfo("basic")
    .then((info) =>
      log(
        `Graphics: ${(info.gpuDevice || [])
          .map(
            (g) =>
              `${(g.vendorId || 0).toString(16)}:${(g.deviceId || 0).toString(16)} driver ${g.driverVersion || "unknown"}${g.active ? " (in use)" : ""}`,
          )
          .join(", ")}`,
      ),
    )
    .catch(() => {});
  const trusted = (contents) => contents === win.webContents;
  // Microphone (never camera) and writing to the clipboard for the Copy buttons.
  // Reading the clipboard stays denied.
  session.defaultSession.setPermissionRequestHandler(
    (contents, permission, callback, details) =>
      callback(
        trusted(contents) &&
          ((permission === "media" && !details.mediaTypes?.includes("video")) ||
            permission === "clipboard-sanitized-write"),
      ),
  );
  session.defaultSession.setPermissionCheckHandler(
    (contents, permission) =>
      trusted(contents) &&
      ["media", "clipboard-sanitized-write"].includes(permission),
  );
  // The only thing the main window may capture is the sound of the call window it opened.
  // (The picture comes with it because Chromium will not capture sound alone; the window
  // drops it immediately.)
  // While listening to this computer instead, it gets everything the computer plays.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const frame = call?.window?.webContents.mainFrame;
    if (request.frame !== win.webContents.mainFrame) callback({});
    else if (frame) callback({ video: frame, audio: frame });
    // On Wayland (Ubuntu's default) asking for the screen opens a sharing dialog every time,
    // so the picture that has to come with the sound is this window's own.
    else if (call?.computer && process.platform === "linux")
      callback({ video: request.frame, audio: "loopback" });
    else if (call?.computer)
      desktopCapturer
        .getSources({
          types: ["screen"],
          thumbnailSize: { width: 0, height: 0 },
        })
        .then(([screen]) => callback({ video: screen, audio: "loopback" }))
        .catch(() => callback({}));
    else callback({});
  });
  protocol.handle("voices-audio", async (request) => {
    try {
      const target = file(new URL(request.url).pathname.slice(1), "wav");
      const size = (await fs.stat(target)).size;
      const range = /^bytes=(\d*)-(\d*)$/.exec(
        request.headers.get("range") || "",
      );
      let start = 0,
        end = size - 1;
      if (range && (range[1] || range[2])) {
        if (range[1]) {
          start = Number(range[1]);
          if (range[2]) end = Math.min(end, Number(range[2]));
        } else start = Math.max(0, size - Number(range[2]));
        if (start > end || start >= size)
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${size}` },
          });
      }
      const body = Readable.toWeb(
        require("node:fs").createReadStream(target, { start, end }),
      );
      return new Response(body, {
        status: range ? 206 : 200,
        headers: {
          "Content-Type": "audio/wav",
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - start + 1),
          ...(range
            ? { "Content-Range": `bytes ${start}-${end}/${size}` }
            : {}),
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  // Links to United Consulting's site open in the person's browser; nothing opens in Voices.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isUnited(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.on("close", (event) => {
    if (recording || busy || call) {
      const answer = dialog.showMessageBoxSync(win, {
        type: "warning",
        buttons: ["Keep Voices open", "Quit"],
        defaultId: 0,
        cancelId: 0,
        message:
          recording || call
            ? "A recording is in progress."
            : "Transcription is in progress.",
        detail:
          recording || call
            ? "Stop and save your recording before quitting to keep it."
            : "Quitting will cancel transcription. Your saved audio is safe.",
      });
      if (answer === 0) event.preventDefault();
    }
  });
  handle("recordings:list", async () => {
    const names = await fs.readdir(root());
    const items = await Promise.all(
      names
        .filter((n) => n.endsWith(".json"))
        .map(async (n) => {
          try {
            return JSON.parse(await fs.readFile(path.join(root(), n), "utf8"));
          } catch {
            return null;
          }
        }),
    );
    return items
      .filter(Boolean)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
  handle("recordings:save", async (item, audio) => {
    validateId(item.id);
    if (!audio || audio.byteLength > 150e6)
      throw new Error("Recording must be smaller than 150 MB.");
    await atomicWrite(file(item.id, "wav"), Buffer.from(audio));
    await atomicWrite(file(item.id, "json"), JSON.stringify(item));
    return item;
  });
  handle("recordings:import", async (sourcePath, title) => {
    if (typeof sourcePath !== "string" || !path.isAbsolute(sourcePath))
      throw new Error("Invalid file");
    const stat = await fs.stat(sourcePath);
    if (!stat.isFile()) throw new Error("Invalid file");
    // Converters stream from disk, so only length matters (checked below). The cap just
    // keeps a mistaken choice from filling the disk with converted audio.
    if (stat.size > 50e9)
      throw new Error("Please choose a file smaller than 50 GB.");
    return addImported(sourcePath, title);
  });
  // Opens a call link in its own window. The main window then records that window's sound
  // (see setDisplayMediaRequestHandler below) and sends it here with call:audio.
  handle("call:join", async (input, signIn) => {
    if (call || recording || busy)
      throw new Error("Finish what Voices is doing before joining a call.");
    const { url, service } = meetingLink(input, {
      allowLocal: !app.isPackaged,
    });
    return { id: openCall(url, service, !!signIn), service };
  });
  // Records what this computer plays (the other people in an online call, in any app) and
  // the microphone: a new recording, or a call the user is in. Nothing joins the call. The
  // main window mixes the two and sends the result here with call:audio, so it goes to disk
  // as it arrives. When macOS has refused this computer's sound, `computer` is false and
  // the window records the microphone alone and says so.
  handle("call:listen", async () => {
    if (call || recording)
      throw new Error("Finish what Voices is doing before recording.");
    const computer = !(
      process.platform === "darwin" &&
      ["denied", "restricted"].includes(
        systemPreferences.getMediaAccessStatus("screen"),
      )
    );
    const id = require("node:crypto").randomUUID();
    call = {
      id,
      window: null,
      computer,
      stream: require("node:fs").createWriteStream(callFile(id)),
      bytes: 0,
    };
    return { id, service: "Call", computer };
  });
  // Signs the call window out of everything by clearing its kept profile.
  handle("call:forget", () =>
    session.fromPartition(SIGNED_IN).clearStorageData(),
  );
  handle("call:audio", async (id, bytes) => {
    if (call?.id !== id) throw new Error("This call has ended.");
    call.bytes += bytes.byteLength;
    if (call.bytes > 4e9) throw new Error("This call recording is too large.");
    await new Promise((resolve, reject) =>
      call.stream.write(Buffer.from(bytes), (error) =>
        error ? reject(error) : resolve(),
      ),
    );
  });
  // Leaves the call and turns what was captured into a recording. With `discard`, the
  // captured audio is deleted instead.
  handle("call:finish", async (id, title, discard) => {
    if (call?.id !== id) throw new Error("This call has ended.");
    const ended = await closeCall(),
      captured = callFile(id);
    if (discard || !ended.bytes) {
      await fs.rm(captured, { force: true });
      if (discard) return null;
      throw new Error("No sound was captured from the call.");
    }
    const item = await addImported(captured, title);
    if (!item)
      throw new Error(
        `The call was recorded, but FFmpeg is needed to convert it and was not found. The audio is kept at ${captured}.`,
      );
    await fs.rm(captured, { force: true });
    return item;
  });
  handle("recordings:update", async (id, changes) => {
    const item = await metadata(id);
    for (const key of ["title", "favorite", "deleted", "speakers", "turns"])
      if (key in changes) item[key] = changes[key];
    if ("knowledge" in changes) item.knowledge = knowledgeRecord(changes.knowledge);
    await atomicWrite(file(id, "json"), JSON.stringify(item));
    return item;
  });
  handle(
    "recordings:audio",
    async (id) => new Uint8Array(await fs.readFile(file(id, "wav"))),
  );
  handle("recordings:export", async (id, kind, data) => {
    const item = await metadata(id);
    const formats = {
      wav: "WAV audio",
      txt: "Plain text",
      json: "JSON",
      md: "Markdown",
      docx: "Word document",
    };
    if (!(kind in formats)) throw new Error("Invalid export");
    const result = await dialog.showSaveDialog(win, {
      defaultPath: `${item.title.replace(/[/\\:*?"<>|]/g, "-")}.${kind}`,
      filters: [{ name: formats[kind], extensions: [kind] }],
    });
    if (result.canceled) return false;
    if (kind === "wav") await fs.copyFile(file(id, "wav"), result.filePath);
    else
      await fs.writeFile(
        result.filePath,
        typeof data === "string" ? data : Buffer.from(data),
      );
    return true;
  });
  // Native right-click menu for a recording. The choice is sent back to the window,
  // which runs the same action as the matching button.
  handle("recordings:menu", async (id) => {
    const item = await metadata(id);
    const act = (action) => () =>
      win.webContents.send("recordings:menu-action", { id, action });
    const ready = item.transcribed && item.turns?.length > 0;
    Menu.buildFromTemplate([
      ...(ready
        ? [
            { label: "Copy Transcript", click: act("copy-transcript") },
            {
              label: "Download Transcript as Word…",
              click: act("download-docx"),
            },
            ...(item.summary
              ? [{ label: "Copy Summary", click: act("copy-summary") }]
              : []),
            { type: "separator" },
          ]
        : []),
      {
        label: item.favorite ? "Remove from Favorites" : "Add to Favorites",
        click: act("favorite"),
      },
      { label: "Export Audio…", click: act("export-audio") },
      { type: "separator" },
      {
        label: item.deleted ? "Restore" : "Delete",
        click: act("delete"),
      },
    ]).popup({ window: win });
  });
  handle("settings:get", settings);
  handle("settings:language", async (language) => {
    if (!validLanguage(language)) throw new Error("Invalid language");
    return saveSettings({ language });
  });
  handle("settings:languages", () => LANGUAGES);
  handle("settings:recordSource", async (recordSource) => {
    if (!["computer", "microphone"].includes(recordSource))
      throw new Error("Invalid source");
    return saveSettings({ recordSource });
  });
  // Connected tools. The window sends a key once, when it is entered, and never gets it back.
  handle("connections:list", () => connections.list());
  handle("connections:save", (input) => connections.save(input));
  handle("connections:remove", (id) => connections.remove(String(id)));
  handle("connections:test", (id) => connections.test(String(id)));
  handle("settings:summaryLanguage", async (summaryLanguage) => {
    if (summaryLanguage !== "original" && !LANGUAGES.includes(summaryLanguage))
      throw new Error("Invalid language");
    return saveSettings({ summaryLanguage });
  });
  // Which harness writes notes; with `choose`, also pick its program by hand.
  handle("settings:agent", async (agent, choose) => {
    if (!(agent in AGENTS)) throw new Error("Invalid agent");
    if (!choose) return saveSettings({ agent });
    const result = await dialog.showOpenDialog(win, {
      title: `Choose the ${AGENTS[agent].name} program`,
      properties: ["openFile"],
    });
    if (result.canceled) return null;
    const s = await settings();
    return saveSettings({
      agent,
      agentPaths: { ...s.agentPaths, [agent]: result.filePaths[0] },
    });
  });
  // Kilo Code, installed by Voices for people without an agent (see tools.cjs).
  let agentInstall = null;
  handle("agents:install", async (id) => {
    if (!AGENTS[id]?.installable) throw new Error("Voices can't install that agent.");
    if (agentInstall) throw new Error(`${AGENTS[id].name} is already being installed.`);
    const send = (state) => win?.webContents.send("agents:install", { id, ...state });
    agentInstall = new AbortController();
    try {
      send({ state: "installing", done: 0, total: 0 });
      const { program, version } = await installKilo({
        directory: path.join(toolsDirectory, id),
        signal: agentInstall.signal,
        onProgress: (progress) => send({ state: "installing", ...progress }),
      });
      const s = await settings();
      const next = await saveSettings({
        agent: id,
        agentPaths: { ...s.agentPaths, [id]: program },
      });
      send({ state: "installed", version });
      log(`${AGENTS[id].name} ${version} installed`);
      return next;
    } catch (error) {
      if (error.name === "AbortError") {
        send({ state: "idle" });
        throw new Error("Cancelled.");
      }
      const message = /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|getaddrinfo/i.test(
        `${error.message} ${error.cause?.code || ""}`,
      )
        ? "This computer seems to be offline."
        : error.message;
      send({ state: "failed", error: message });
      throw new Error(message);
    } finally {
      agentInstall = null;
    }
  });
  handle("agents:cancelInstall", () => agentInstall?.abort());
  // Agents on a server over SSH (see remote.cjs). New server details forget what the last
  // check found there; the window checks again right after saving.
  handle("settings:agentServer", async (runsOn, input) => {
    if (runsOn === "computer") return saveSettings({ agentRunsOn: "computer" });
    if (runsOn !== "server") throw new Error("Invalid choice");
    const s = await settings();
    const server = cleanServer({
      host: input?.host,
      user: input?.user,
      port: input?.port,
      identityFile: s.agentServer?.identityFile,
    });
    const before = s.agentServer
      ? cleanServer({ ...s.agentServer, identityFile: undefined })
      : null;
    const moved =
      JSON.stringify({ ...server, identityFile: undefined }) !==
      JSON.stringify(before);
    return saveSettings({
      agentRunsOn: "server",
      agentServer: server,
      ...(moved ? { serverFound: null, serverSystem: null, serverCheckedAt: null } : {}),
    });
  });
  // The private key to use, chosen in a file dialog; `clear` goes back to the SSH agent and
  // ~/.ssh/config. Only its location is saved.
  handle("settings:agentServerKey", async (clear) => {
    const s = await settings();
    if (!s.agentServer?.host) throw new Error("Enter the server first.");
    let identityFile = "";
    if (!clear) {
      const result = await dialog.showOpenDialog(win, {
        title: "Choose your SSH private key",
        defaultPath: path.join(require("node:os").homedir(), ".ssh"),
        properties: ["openFile", "showHiddenFiles"],
      });
      if (result.canceled) return null;
      identityFile = result.filePaths[0];
      if (identityFile.endsWith(".pub"))
        throw new Error(
          "That is the public key. Choose the private key beside it (the same name without .pub).",
        );
    }
    return saveSettings({
      agentServer: cleanServer({ ...s.agentServer, identityFile }),
    });
  });
  const agentCommands = () =>
    Object.fromEntries(
      Object.entries(AGENTS).map(([id, agent]) => [id, agent.commands]),
    );
  const saveCheck = (result) =>
    saveSettings({
      serverFound: result.found,
      serverSystem: result.system,
      serverCheckedAt: new Date().toISOString(),
    });
  handle("agents:checkServer", async () => {
    const s = await settings();
    return saveCheck(
      await checkServer(cleanServer(s.agentServer), agentCommands()),
    );
  });
  // Voices' own key (made once), for servers that take a pasted key, as many VPS dashboards
  // do. With a server set up, Voices signs in with it from then on.
  handle("agents:createKey", async () => {
    const key = ensureKey(sshKeyDirectory);
    const s = await settings();
    return s.agentServer?.host
      ? saveSettings({
          agentServer: cleanServer({ ...s.agentServer, identityFile: key.path }),
        })
      : s;
  });
  // A password, once (see keysetup.cjs): Voices' key goes onto the server, the password is
  // forgotten, and the check runs with the key.
  handle("agents:passwordSetup", async (input) => {
    const server = cleanServer({
      host: input?.host,
      user: input?.user,
      port: input?.port,
    });
    if (!server.user)
      throw new Error("Enter the user name too, such as root or ubuntu.");
    const password = String(input?.password || "");
    if (!password) throw new Error("Enter the password.");
    const key = ensureKey(sshKeyDirectory);
    await addKeyWithPassword(server, password, key.publicKey);
    const withKey = { ...server, identityFile: key.path };
    await saveSettings({
      agentRunsOn: "server",
      agentServer: withKey,
      serverFound: null,
      serverSystem: null,
      serverCheckedAt: null,
    });
    let result;
    try {
      result = await checkServer(withKey, agentCommands());
    } catch (error) {
      throw new Error(
        `Voices’ key was added to ${serverLabel(server)}, but signing in with it failed: ${error.message}`,
      );
    }
    return saveCheck(result);
  });
  // Where an agent is on the server, when the check can't find it (empty clears it).
  handle("settings:serverAgentPath", async (id, value) => {
    if (!(id in AGENTS)) throw new Error("Invalid agent");
    const text = String(value || "").trim();
    if (text && !/^(\/|~\/)[^\0\r\n]{1,1000}$/.test(text))
      throw new Error(
        "Enter the full path on the server, such as /home/you/.local/bin/claude or ~/.local/bin/claude.",
      );
    const s = await settings();
    const paths = { ...s.serverAgentPaths };
    if (text) paths[id] = text;
    else delete paths[id];
    return saveSettings({ serverAgentPaths: paths });
  });
  // Speaker-aware notes (summary, minutes, action items…) written by the user's agent
  // harness. Only transcript text is sent, to whichever model that harness is set up to use.
  handle("summary:create", async (id, workflow = "summary", question = "") => {
    if (summaryProcess) throw new Error("Your agent is already writing.");
    if (!(workflow in WORKFLOWS)) throw new Error("Invalid workflow");
    if (workflow === "ask" && !String(question).trim())
      throw new Error("Type a question first.");
    const item = await metadata(id);
    if (!item.transcribed || !item.turns?.length)
      throw new Error("Transcribe this recording first.");
    const { s, agent, binary, server } = await readyAgent();
    summaryCancelled = false;
    try {
      const text = await runAgent(
        s.agent,
        binary,
        buildPrompt(item, s.summaryLanguage, workflow, question),
        path.join(
          app.getPath("userData"),
          "cache",
          `summary-${validateId(id)}`,
        ),
        (child) => (summaryProcess = child),
        server,
      );
      if (summaryCancelled) throw new Error("Cancelled.");
      // Re-read so edits made while the agent was working (names, title) are kept.
      const latest = await metadata(id);
      const note = {
        text,
        language: s.summaryLanguage,
        createdAt: new Date().toISOString(),
        speakers: item.speakers,
        agent: agent.name,
        ...(workflow === "ask"
          ? { question: String(question).trim().slice(0, 2000) }
          : {}),
      };
      // The summary keeps its original place; other notes sit beside it by workflow.
      if (workflow === "summary") latest.summary = note;
      else latest.notes = { ...latest.notes, [workflow]: note };
      await atomicWrite(file(id, "json"), JSON.stringify(latest));
      return latest;
    } finally {
      summaryProcess = null;
    }
  });
  // Names for the voices, as the conversation itself gives them (introductions, people
  // addressed by name). Suggestions only: the window shows them and the user decides.
  handle("speakers:infer", async (id) => {
    if (summaryProcess) throw new Error("Your agent is already writing.");
    const item = await metadata(id);
    if (!item.transcribed || !item.turns?.length)
      throw new Error("Transcribe this recording first.");
    const { s, binary, server } = await readyAgent();
    summaryCancelled = false;
    try {
      const text = await runAgent(
        s.agent,
        binary,
        buildNamesPrompt(item),
        path.join(app.getPath("userData"), "cache", `names-${validateId(id)}`),
        (child) => (summaryProcess = child),
        server,
      );
      if (summaryCancelled) throw new Error("Cancelled.");
      return parseNames(text, item);
    } finally {
      summaryProcess = null;
    }
  });
  // "Add to knowledge base" (src/knowledge.ts). The window reads the vault and chooses what to
  // write; the vault itself is one Obsidian lists or a folder the user picked here, never a
  // path the window names, and vault.cjs keeps every page inside it.
  const vaultInfo = (where) => ({ path: where, name: path.basename(where) });
  const currentVault = async () => {
    const { vaultPath } = await settings();
    if (!vaultPath) throw new Error("Choose your Obsidian vault first.");
    try {
      if ((await fs.stat(vaultPath)).isDirectory()) return vaultFiles(vaultPath);
    } catch {}
    throw new Error("Your Obsidian vault isn't where it was. Choose it again.");
  };
  handle("vault:known", async () => {
    const { vaultPath } = await settings();
    return { current: vaultPath ? vaultInfo(vaultPath) : null, found: await knownVaults() };
  });
  handle("vault:use", async (where) => {
    if (where === null) {
      await saveSettings({ vaultPath: null });
      return null;
    }
    if (!(await knownVaults()).some((v) => v.path === where))
      throw new Error("That isn't one of Obsidian's vaults.");
    await saveSettings({ vaultPath: where });
    return vaultInfo(where);
  });
  handle("vault:choose", async () => {
    const result = await dialog.showOpenDialog(win, {
      title: "Choose your Obsidian vault",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    await saveSettings({ vaultPath: result.filePaths[0] });
    return vaultInfo(result.filePaths[0]);
  });
  handle("vault:list", async () => (await currentVault()).list());
  handle("vault:read", async (relative) => (await currentVault()).read(relative));
  handle("vault:write", async (relative, text, expected) =>
    (await currentVault()).write(relative, text, expected),
  );
  handle("vault:open", async (relative) => {
    const files = await currentVault();
    await shell.openExternal(obsidianLink(files.name, relative));
  });
  // The agent proposes the pages; besides the transcript it gets the vault pages the window
  // chose about the people and companies in it.
  handle("knowledge:plan", async (id, context) => {
    if (summaryProcess) throw new Error("Your agent is already writing.");
    const item = await metadata(id);
    if (!item.transcribed || !item.turns?.length)
      throw new Error("Transcribe this recording first.");
    const { s, agent, binary, server } = await readyAgent();
    summaryCancelled = false;
    try {
      const text = await runAgent(
        s.agent,
        binary,
        buildKnowledgePrompt(item, context, s.summaryLanguage),
        path.join(app.getPath("userData"), "cache", `knowledge-${validateId(id)}`),
        (child) => (summaryProcess = child),
        server,
      );
      if (summaryCancelled) throw new Error("Cancelled.");
      return { ...parseKnowledge(text, item, context), agent: agent.name };
    } finally {
      summaryProcess = null;
    }
  });
  // Odoo, for the Speakers tab (see odoosync.cjs).
  const odoo = odooSync({
    connections,
    read: metadata,
    change: async (id, edit) => {
      const latest = await metadata(id);
      edit(latest);
      await atomicWrite(file(id, "json"), JSON.stringify(latest));
      return latest;
    },
  });
  handle("odoo:find", odoo.find);
  handle("odoo:apply", odoo.apply);
  handle("odoo:open", async (connectionId, contactId) =>
    shell.openExternal(await odoo.address(connectionId, contactId)),
  );
  handle("summary:cancel", () => {
    summaryCancelled = true;
    summaryProcess?.kill("SIGTERM");
  });
  handle("engine:status", async () => {
    const s = await settings();
    try {
      await fs.access(s.enginePath, 1);
      await fs.access(s.modelPath);
      return { ready: speech.check().state === "installed", speech: speech.state() };
    } catch {
      return { ready: false, speech: speech.check() };
    }
  });
  handle("speech:state", () => speech.check());
  handle("speech:install", () => {
    speech.install().then(
      () => log("Transcription installed"),
      (error) => log(`Installing transcription stopped: ${error.message}`),
    );
    return speech.state();
  });
  handle("speech:cancel", () => speech.stop());
  handle("engine:transcribe", async (id) => {
    if (busy) throw new Error("A transcription is already running.");
    busy = true;
    cancelled = false;
    const source = file(id, "wav"),
      cache = path.join(app.getPath("userData"), "cache", validateId(id));
    const report = (update) => {
      stage = update.message;
      win.webContents.send("engine:progress", { id, ...update });
    };
    try {
      const s = await settings();
      if (speech.check().state !== "installed")
        throw new Error(
          "Transcription isn't installed yet. Click Install transcription first.",
        );
      const result = await transcribeRecording({
        source,
        cache,
        language: s.language,
        modelPath: s.modelPath,
        run: (args, timeout) => runEngine(s.enginePath, args, timeout),
        coolDown,
        isCancelled: () => cancelled,
        report,
      });
      // Re-read so edits made while the engine was working (title, names) are kept.
      const item = applyTranscript(await metadata(id), result);
      await atomicWrite(file(id, "json"), JSON.stringify(item));
      await fs.rm(cache, { recursive: true, force: true });
      return item;
    } finally {
      busy = false;
    }
  });
  handle("engine:cancel", stopEngine);
  powerMonitor.on("thermal-state-change", onThermalChange);
  handle("recording:state", (value) => {
    recording = !!value;
  });
  handle(
    "microphone:request",
    async () =>
      process.platform !== "darwin" ||
      (await systemPreferences.askForMediaAccess("microphone")),
  );
  app.setAboutPanelOptions({
    applicationName: "Voices",
    copyright: "© United Consulting Asia",
    credits: "Made by United Consulting Asia\nwww.unitedconsulting.asia",
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === "darwin"
        ? [
            {
              label: "Voices",
              submenu: [
                { role: "about" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit" },
              ],
            },
          ]
        : [{ role: "fileMenu" }]),
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
      {
        role: "help",
        submenu: [
          { label: "More AI Tools and Consulting", click: () => void shell.openExternal(AI_SERVICES) },
          { label: "Contact United Consulting", click: () => void shell.openExternal(CONTACT) },
        ],
      },
    ]),
  );
  await (dev
    ? win.loadURL("http://127.0.0.1:5173")
    : win.loadFile(path.join(__dirname, "../dist/index.html")));
});
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  speech.stop();
  call?.window?.destroy();
  stopEngine();
  summaryProcess?.kill("SIGTERM");
});
