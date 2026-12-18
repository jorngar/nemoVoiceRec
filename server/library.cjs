// One person's recordings on the web server, in a folder of their own:
//   recordings/<id>.wav and .json   the library, in the desktop app's format
//   incoming/<id>.audio and .json   recordings still arriving from the browser
//   cache/                          work in progress
// Ids are random and checked, and each request only ever reaches the signed-in person's
// folder.
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { importAudio } = require("../electron/importer.cjs");
const { knowledgeRecord } = require("../electron/knowledge.cjs");
const { PRIVATE, writeJSON, readJSON, Problem } = require("./files.cjs");

const MAX_STREAM = 4e9;
const FREE_SPACE = 2e9;
const validId = (id) => {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
    throw new Problem(404, "That recording doesn't exist.");
  return id;
};
const cleanTitle = (value, fallback) =>
  String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) || fallback;

function createLibrary({ directory, ffmpegPath, now = Date.now }) {
  const at = (...parts) => path.join(directory, ...parts);
  for (const name of ["recordings", "incoming", "cache"])
    fs.mkdirSync(at(name), { recursive: true, mode: 0o700 });
  const wav = (id) => at("recordings", `${validId(id)}.wav`);
  const json = (id) => at("recordings", `${validId(id)}.json`);
  // Changes to one file wait for each other, so none is lost.
  const chains = new Map();
  function inTurn(key, work) {
    const result = (chains.get(key) || Promise.resolve()).then(work);
    const settled = result.catch(() => {});
    chains.set(key, settled);
    void settled.then(() => chains.get(key) === settled && chains.delete(key));
    return result;
  }
  async function needSpace() {
    const { bavail, bsize } = await fsp.statfs(directory);
    if (bavail * bsize < FREE_SPACE)
      throw new Problem(507, "The server is almost out of disk space. Tell your administrator.");
  }
  const read = (id) =>
    readJSON(json(id)).catch((error) => {
      throw error.code === "ENOENT"
        ? new Problem(404, "That recording doesn't exist.")
        : error;
    });
  const change = (id, edit) =>
    inTurn(id, async () => {
      const item = await read(id);
      const next = (await edit(item)) || item;
      await writeJSON(json(id), next);
      return next;
    });
  async function list() {
    const names = (await fsp.readdir(at("recordings"))).filter((n) => /^[0-9a-f-]{36}\.json$/.test(n));
    const items = await Promise.all(names.map((n) => readJSON(at("recordings", n)).catch(() => null)));
    return items.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  // Converts a media file that arrived from a browser into a recording; null when FFmpeg
  // can't read it.
  async function convert(source, title, createdAt) {
    await needSpace();
    const id = crypto.randomUUID();
    const prepared = await importAudio(source, wav(id), { ffmpegPath, untrusted: true });
    if (!prepared) return null;
    const refuse = async (message) => {
      await fsp.rm(wav(id), { force: true });
      throw new Problem(400, message);
    };
    if (prepared.duration > 8 * 3600)
      await refuse("Please split recordings longer than eight hours before importing.");
    if (prepared.duration < 0.2) await refuse("Record a little longer before saving.");
    await fsp.chmod(wav(id), 0o600);
    const item = {
      id,
      title: cleanTitle(title, "Recording"),
      createdAt: createdAt || new Date(now()).toISOString(),
      duration: prepared.duration,
      peaks: prepared.peaks,
      favorite: false,
      deleted: false,
      turns: [],
      speakers: {},
    };
    await writeJSON(json(id), item);
    return item;
  }

  // --- Recordings arriving live ---
  // The browser sends numbered pieces. A piece is added once: when an answer got lost and
  // the browser sends it again, it is only confirmed. The note beside the audio says how
  // much of the file is good, so a crash between the two writes repeats a piece safely.
  const part = (id) => at("incoming", `${validId(id)}.audio`);
  const note = (id) => at("incoming", `${validId(id)}.json`);
  const incoming = (id) =>
    readJSON(note(id)).catch((error) => {
      throw error.code === "ENOENT"
        ? new Problem(410, "This recording has already ended.")
        : error;
    });
  async function startStream() {
    await needSpace();
    const id = crypto.randomUUID();
    await fsp.writeFile(part(id), "", PRIVATE);
    await writeJSON(note(id), { id, startedAt: now(), heardAt: now(), next: 0, bytes: 0 });
    return { id };
  }
  const addPiece = (id, number, bytes) =>
    inTurn(id, async () => {
      const state = await incoming(id);
      if (number < state.next) return { next: state.next };
      if (number > state.next)
        throw new Problem(409, "A piece of this recording is missing.");
      if (state.bytes + bytes.length > MAX_STREAM)
        throw new Problem(413, "This recording is too large.");
      if (number % 60 === 0) await needSpace();
      const handle = await fsp.open(part(id), "r+");
      try {
        await handle.truncate(state.bytes);
        await handle.write(bytes, 0, bytes.length, state.bytes);
      } finally {
        await handle.close();
      }
      state.next++;
      state.bytes += bytes.length;
      state.heardAt = now();
      await writeJSON(note(id), state);
      return { next: state.next };
    });
  const dropStream = (id) =>
    inTurn(id, async () => {
      await fsp.rm(part(id), { force: true });
      await fsp.rm(note(id), { force: true });
    });
  const finishStream = (id, title) =>
    inTurn(id, async () => {
      const state = await incoming(id);
      if (!state.bytes) {
        await fsp.rm(part(id), { force: true });
        await fsp.rm(note(id), { force: true });
        throw new Problem(400, "No sound was captured.");
      }
      const item = await convert(part(id), title, new Date(state.startedAt).toISOString());
      if (!item) throw new Problem(422, "The server couldn't read this recording's audio.");
      await fsp.rm(part(id), { force: true });
      await fsp.rm(note(id), { force: true });
      return item;
    });
  // Recordings that stopped arriving without being finished (a closed tab, a crash).
  async function unfinished(quietFor) {
    const names = (await fsp.readdir(at("incoming"))).filter((n) => /^[0-9a-f-]{36}\.json$/.test(n));
    const states = await Promise.all(names.map((n) => readJSON(at("incoming", n)).catch(() => null)));
    return states
      .filter((s) => s && now() - s.heardAt > quietFor)
      .sort((a, b) => a.startedAt - b.startedAt)
      .map(({ id, startedAt, heardAt, bytes }) => ({ id, startedAt, heardAt, bytes }));
  }

  const USER_SETTINGS = { language: "auto", summaryLanguage: "original" };
  return {
    directory,
    cache: (name) => at("cache", name),
    wav,
    list,
    read,
    change,
    convert,
    needSpace,
    // What the window may change about a recording; everything else is the server's.
    update: (id, changes) =>
      change(id, (item) => {
        if (typeof changes.title === "string") item.title = cleanTitle(changes.title, item.title);
        for (const key of ["favorite", "deleted"])
          if (typeof changes[key] === "boolean") item[key] = changes[key];
        if (changes.speakers && typeof changes.speakers === "object")
          item.speakers = Object.fromEntries(
            Object.entries(changes.speakers)
              .filter(([key]) => /^[\w-]{1,40}$/.test(key))
              .slice(0, 100)
              .map(([key, name]) => [key, String(name).slice(0, 120)]),
          );
        if (Array.isArray(changes.turns)) item.turns = changes.turns;
        if ("knowledge" in changes) item.knowledge = knowledgeRecord(changes.knowledge);
      }),
    remove: (id) =>
      inTurn(id, async () => {
        const item = await read(id);
        if (!item.deleted) throw new Problem(400, "Move it to Recently deleted first.");
        await fsp.rm(json(id), { force: true });
        await fsp.rm(wav(id), { force: true });
        await fsp.rm(at("cache", id), { recursive: true, force: true });
      }),
    startStream,
    addPiece,
    dropStream,
    finishStream,
    unfinished,
    settings: async () => ({ ...USER_SETTINGS, ...(await readJSON(at("settings.json"), {})) }),
    saveSettings: (changes) =>
      inTurn("settings", async () => {
        const next = { ...USER_SETTINGS, ...(await readJSON(at("settings.json"), {})), ...changes };
        await writeJSON(at("settings.json"), next);
        return next;
      }),
  };
}
module.exports = { createLibrary, cleanTitle };
