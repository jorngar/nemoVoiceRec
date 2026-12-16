import type { Bridge, Recording, RecordSource } from "./types";
import { hostedBridge } from "./hosted";
import { support } from "./capture";
// The web version with a server and accounts (`vite build --mode hosted`). Without it, a
// browser gets the preview, which keeps everything in the browser itself.
export const HOSTED = !window.voices && import.meta.env.MODE === "hosted";
// Where recordings are, in the app's own words.
export const PLACE = window.voices
  ? /Mac/.test(navigator.userAgent)
    ? "this Mac"
    : "this computer"
  : HOSTED
    ? "your Voices server"
    : "this browser";
// What a new recording hears is a choice about this computer, so it stays in this browser.
const SOURCE_KEY = "voices.recordSource";
const recordSource = (): RecordSource => {
  if (support().reach === "none") return "microphone";
  const saved = localStorage.getItem(SOURCE_KEY);
  return (saved || (HOSTED ? "computer" : "microphone")) === "computer"
    ? "computer"
    : "microphone";
};
function download(data: BlobPart, title: string, kind: string) {
  const types: Record<string, string> = {
    wav: "audio/wav",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    md: "text/markdown",
    json: "application/json",
  };
  const url = URL.createObjectURL(
    new Blob([data], { type: types[kind] || "text/plain" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title.replace(/[/\\:*?"<>|]/g, "-")}.${kind}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
let opened: Promise<IDBDatabase> | null = null;
const database = () =>
  (opened ||= new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open("voices", 1);
  req.onupgradeneeded = () =>
    req.result.createObjectStore("recordings", { keyPath: "id" });
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
  }));
async function store<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("recordings", mode);
    const req = operation(tx.objectStore("recordings"));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
const browser: Bridge = {
  list: async () =>
    (await store("readonly", (s) => s.getAll())).map(
      ({ audio, ...item }) => item as Recording,
    ),
  save: async (item, audio) => {
    await store("readwrite", (s) => s.put({ ...item, audio }));
    return item;
  },
  update: async (id, changes) => {
    const old = await store("readonly", (s) => s.get(id));
    const next = { ...old, ...changes };
    await store("readwrite", (s) => s.put(next));
    const { audio, ...item } = next;
    return item;
  },
  // Stored as a Blob (older libraries: an ArrayBuffer) so long recordings stay out of memory.
  audio: async (id) =>
    new Blob([(await store("readonly", (s) => s.get(id))).audio], {
      type: "audio/wav",
    }),
  export: async (id, kind, content) => {
    const data = kind === "wav" ? await browser.audio(id) : content || "";
    const title = (await store("readonly", (s) => s.get(id)))?.title || id;
    download(data as BlobPart, String(title), kind);
    return true;
  },
  // The browser asks which tab or screen to share each time, so the microphone alone is the
  // default here; the desktop app hears the computer without asking.
  settings: async () => ({
    enginePath: "Available in the desktop app",
    modelPath: "NVIDIA Nemotron 3 Diarization",
    recordSource: recordSource(),
  }),
  setRecordSource: async (source) => {
    localStorage.setItem(SOURCE_KEY, source);
    return browser.settings();
  },
  status: async () => ({ ready: false }),
  transcribe: async () => {
    throw new Error(
      "Open the Voices desktop app to transcribe locally with NVIDIA.",
    );
  },
  cancel: async () => {},
  recording: async () => {},
  microphone: async () => true,
  onProgress: () => () => {},
};
export const api: Bridge =
  window.voices ||
  (HOSTED
    ? hostedBridge({
        recordSource,
        setRecordSource: (source) => localStorage.setItem(SOURCE_KEY, source),
        download,
      })
    : browser);
