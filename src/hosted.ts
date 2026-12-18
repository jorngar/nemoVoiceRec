// The web version with a server (server/app.cjs): recordings are sent there as they happen,
// and it keeps, transcribes and summarises them. Built with `npm run build:hosted`.
import type {
  AgentInstall,
  Bridge,
  Progress,
  Recording,
  Settings,
  SpeechSetup,
  StreamState,
} from "./types";

export type Person = {
  id: string;
  email: string;
  name: string;
  admin: boolean;
  ready?: boolean;
  odoo?: boolean;
  createdAt?: string;
};
// Signing in with Odoo: where its apps are.
export type Sso = { home: string };
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const OFFLINE = "Can’t reach the Voices server. Check your connection.";
export const SIGNED_OUT = "voices:signed-out";

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  timeout = 60000,
): Promise<T> {
  const raw = body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        "X-Voices": "1",
        ...(body === undefined || raw ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : raw ? (body as Blob) : JSON.stringify(body),
      signal: timeout ? AbortSignal.timeout(timeout) : undefined,
    });
  } catch {
    throw new Refused(0, OFFLINE);
  }
  const value = await response.json().catch(() => null);
  if (response.ok) return value as T;
  if (response.status === 401 && path !== "/sign-in")
    window.dispatchEvent(new Event(SIGNED_OUT));
  throw new Refused(
    response.status,
    value?.error || "The Voices server isn’t answering properly. Try again in a moment.",
  );
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- Accounts ---
export const account = {
  me: () => call<{ user: Person | null; sso?: Sso }>("GET", "/me"),
  signIn: (email: string, password: string) =>
    call<{ user: Person }>("POST", "/sign-in", { email, password }).then((r) => r.user),
  signOut: () => call<{ next?: string }>("POST", "/sign-out", {}),
  apps: () => call<{ name: string; url: string }[]>("GET", "/sso/apps"),
  link: (link: string) => call<{ email: string; name: string }>("POST", "/link", { link }),
  useLink: (link: string, password: string) =>
    call<{ user: Person }>("POST", "/link/use", { link, password }).then((r) => r.user),
  changePassword: (current: string, next: string) => call("POST", "/password", { current, next }),
  people: () => call<Person[]>("GET", "/people"),
  add: (person: { email: string; name: string; admin: boolean }) =>
    call<{ user: Person; link: string }>("POST", "/people", person),
  newLink: (id: string) => call<{ link: string }>("POST", `/people/${id}/link`, {}).then((r) => r.link),
  remove: (id: string) => call("DELETE", `/people/${id}`),
};

// --- Jobs: started on the server, then asked about until they end ---
type Job<T> = {
  id: string;
  kind: string;
  about: string;
  state: "waiting" | "running" | "done" | "failed" | "cancelled";
  version: number;
  unchanged?: boolean;
  ahead?: number;
  progress?: Partial<Progress>;
  result?: T;
  error?: string;
};
async function follow<T>(job: Job<T>, onChange?: (job: Job<T>) => void): Promise<T> {
  let version = 0;
  for (;;) {
    if (!job.unchanged) {
      version = job.version;
      if (job.state === "done") return job.result as T;
      if (job.state === "failed" || job.state === "cancelled")
        throw new Error(job.error || "Cancelled.");
      onChange?.(job);
    }
    await pause(1000);
    try {
      job = await call<Job<T>>("GET", `/jobs/${job.id}?since=${version}`);
    } catch (error) {
      // The job goes on without us; ask again when the connection is back.
      const status = error instanceof Refused ? error.status : 0;
      if (status && status < 500 && status !== 401) throw error;
      await pause(2000);
    }
  }
}

// --- A recording on its way to the server ---
// Pieces wait here until the server has confirmed them, so a dropped connection costs
// nothing: recording goes on, and what piled up is sent when the server answers again.
class Outbox {
  private waiting: ArrayBuffer[] = [];
  private number = 0;
  private sending: Promise<void> | null = null;
  private closed = false;
  failed: Error | null = null;
  constructor(
    readonly id: string,
    private onState: (state: StreamState) => void,
  ) {}
  add(bytes: ArrayBuffer) {
    this.waiting.push(bytes);
    this.sending ||= this.send().finally(() => (this.sending = null));
  }
  private async send() {
    let late = false;
    while (this.waiting.length && !this.closed) {
      // Everything that piled up goes together. The same piece is sent until it arrives:
      // the server keeps each number once, so a lost answer can't repeat sound.
      let size = 0,
        count = 0;
      for (const part of this.waiting) {
        if (count && size + part.byteLength > 4e6) break;
        size += part.byteLength;
        count++;
      }
      const piece = new Blob(this.waiting.slice(0, count));
      for (let wait = 1000; ; wait = Math.min(wait * 2, 15000)) {
        try {
          await call("POST", `/streams/${this.id}/${this.number}`, piece, 30000);
          break;
        } catch (error) {
          const status = error instanceof Refused ? error.status : 0;
          if (this.closed) return;
          if (status && status < 500 && ![401, 408, 429].includes(status)) {
            this.failed = error as Error;
            return;
          }
          if (status === 507) {
            this.failed = error as Error;
            return;
          }
          late = true;
          this.onState({ late: true, signedOut: status === 401 });
          await Promise.race([
            pause(wait),
            new Promise((r) => window.addEventListener("online", r, { once: true })),
          ]);
        }
      }
      this.waiting.splice(0, count);
      this.number++;
    }
    if (late) this.onState({ late: false });
  }
  async flush() {
    while (this.sending) await this.sending;
    if (this.failed) throw this.failed;
  }
  drop() {
    this.closed = true;
    this.waiting = [];
  }
}

const listeners = <T>() => {
  const all = new Set<(value: T) => void>();
  return {
    tell: (value: T) => all.forEach((fn) => fn(value)),
    on: (fn: (value: T) => void) => {
      all.add(fn);
      return () => void all.delete(fn);
    },
  };
};
const progress = listeners<Progress>(),
  streams = listeners<StreamState>(),
  speech = listeners<SpeechSetup>(),
  agentInstall = listeners<AgentInstall>();

export function hostedBridge(shared: {
  recordSource: () => Settings["recordSource"];
  setRecordSource: (source: NonNullable<Settings["recordSource"]>) => void;
  download: (data: BlobPart, title: string, kind: string) => void;
}): Bridge {
  const outboxes = new Map<string, Outbox>();
  const titles = new Map<string, string>();
  let transcribing: string | null = null,
    writing: string | null = null;
  const settings = (s: Settings): Settings => ({ ...s, recordSource: shared.recordSource() });
  const change = (changes: object) => call<Settings>("PATCH", "/settings", changes).then(settings);
  const remember = (items: Recording[]) => {
    items.forEach((i) => titles.set(i.id, i.title));
    return items;
  };
  async function watchSpeech() {
    for (;;) {
      await pause(1000);
      const state = await call<SpeechSetup>("GET", "/speech").catch(() => null);
      if (!state) continue;
      speech.tell(state);
      if (state.state !== "installing" && state.state !== "checking") return;
    }
  }
  async function upload(file: Blob, title: string) {
    const job = await call<Job<Recording | null>>(
      "POST",
      `/import?title=${encodeURIComponent(title)}`,
      file,
      0,
    );
    return follow(job);
  }
  const write = async <T,>(body: object) => {
    const job = await call<Job<T>>("POST", "/jobs", body);
    writing = job.id;
    try {
      return await follow(job);
    } finally {
      writing = null;
    }
  };
  const bridge: Bridge = {
    list: () => call<Recording[]>("GET", "/recordings").then(remember),
    save: async (item, audio) => {
      const saved = await upload(audio instanceof Blob ? audio : new Blob([audio]), item.title);
      if (!saved) throw new Error("the server couldn’t read this file.");
      return saved;
    },
    importFile: upload,
    update: (id, changes) => {
      if (changes.title) titles.set(id, changes.title);
      return call("PATCH", `/recordings/${id}`, changes);
    },
    remove: async (id) => void (await call("DELETE", `/recordings/${id}`)),
    audioUrl: (id) => `/api/recordings/${id}/audio`,
    audio: async (id) => (await fetch(`/api/recordings/${id}/audio`)).blob(),
    export: async (id, kind, content) => {
      if (kind === "wav") {
        const a = document.createElement("a");
        a.href = `/api/recordings/${id}/audio?download`;
        a.click();
      } else shared.download((content || "") as BlobPart, titles.get(id) || id, kind);
      return true;
    },

    listenToCall: async () => {
      const { id } = await call<{ id: string }>("POST", "/streams", {});
      outboxes.set(id, new Outbox(id, streams.tell));
      return { id, service: "Call" };
    },
    callAudio: async (id, bytes) => {
      const outbox = outboxes.get(id);
      if (!outbox) throw new Error("This recording has ended.");
      if (outbox.failed) throw outbox.failed;
      outbox.add(bytes);
    },
    finishCall: async (id, title, discard) => {
      const outbox = outboxes.get(id);
      outboxes.delete(id);
      if (discard) {
        outbox?.drop();
        await call("DELETE", `/streams/${id}`);
        return null;
      }
      let cut = "";
      // A refused piece ends the recording, but what had arrived is still saved.
      await outbox?.flush().catch((e) => (cut = e.message));
      const item = await follow(await call<Job<Recording>>("PUT", `/streams/${id}`, { title }));
      if (cut) console.warn("Recording cut short:", cut);
      return item;
    },
    onStreamState: streams.on,
    unfinished: () => call("GET", "/streams"),

    settings: () => call<Settings>("GET", "/settings").then(settings),
    setRecordSource: async (source) => {
      shared.setRecordSource(source);
      return bridge.settings();
    },
    languages: () => call("GET", "/languages"),
    setLanguage: (language) => change({ language }),
    setSummaryLanguage: (summaryLanguage) => change({ summaryLanguage }),

    status: async () => {
      const state = await call<SpeechSetup>("GET", "/speech");
      if (state.state === "installing") void watchSpeech();
      return { ready: state.state === "installed", speech: state };
    },
    onSpeechState: speech.on,
    transcribe: async (id) => {
      const job = await call<Job<Recording>>("POST", "/jobs", { kind: "transcribe", recording: id });
      transcribing = job.id;
      try {
        return await follow(job, (j) =>
          progress.tell({
            id,
            message:
              j.state === "waiting"
                ? j.ahead
                  ? `Waiting for ${j.ahead === 1 ? "another recording" : `${j.ahead} other recordings`} to finish…`
                  : "Starting…"
                : "Starting…",
            ...j.progress,
          }),
        );
      } finally {
        transcribing = null;
      }
    },
    cancel: async () => {
      if (transcribing) await call("DELETE", `/jobs/${transcribing}`);
    },
    // A transcription started before this page was opened (or in another tab).
    transcribing: async () =>
      (await call<Job<unknown>[]>("GET", "/jobs")).find((j) => j.kind === "transcribe")?.about || null,
    summarize: (id, workflow, question) =>
      write<Recording>({ kind: "note", recording: id, workflow, question }),
    inferSpeakers: (id) => write({ kind: "names", recording: id }),
    knowledgePlan: (id, context) => write({ kind: "knowledge", recording: id, context }),
    cancelSummary: async () => {
      if (writing) await call("DELETE", `/jobs/${writing}`);
    },
    connections: () => call("GET", "/connections"),
    saveConnection: (input) => call("POST", "/connections", input),
    removeConnection: (id) => call("DELETE", `/connections/${id}`),
    testConnection: (id) => call("POST", `/connections/${id}/test`, {}),
    odooFind: (connection, names) => call("POST", "/odoo/find", { connection, names }),
    odooApply: (connection, recording, steps) =>
      call("POST", "/odoo/apply", { connection, recording, steps }, 180000),
    odooOpen: async (connection, contact) => {
      const { address } = await call<{ address: string }>("POST", "/odoo/address", { connection, contact });
      window.open(address, "_blank", "noopener,noreferrer");
    },
    recording: async () => {},
    microphone: async () => true,
    onProgress: progress.on,
  };
  return bridge;
}
// What only an administrator can do: install the programs the server works with.
export const administer = (bridge: Bridge) =>
  Object.assign(bridge, {
    setAgent: async (agent: string) => {
      await call("PATCH", "/settings", { agent });
      return bridge.settings();
    },
    installSpeech: async () => {
      const state = await call<SpeechSetup>("POST", "/speech", {});
      void (async () => {
        for (;;) {
          await pause(1000);
          const now = await call<SpeechSetup>("GET", "/speech").catch(() => null);
          if (!now) continue;
          speech.tell(now);
          if (now.state !== "installing" && now.state !== "checking") return;
        }
      })();
      return state;
    },
    cancelSpeechInstall: async () => void (await call("DELETE", "/speech")),
    installAgent: async () => {
      agentInstall.tell(await call<AgentInstall>("POST", "/agent", {}));
      for (;;) {
        await pause(1000);
        const now = await call<AgentInstall>("GET", "/agent").catch(() => null);
        if (!now) continue;
        agentInstall.tell(now);
        if (now.state === "failed") throw new Error(now.error);
        if (now.state !== "installing") return bridge.settings();
      }
    },
    onAgentInstall: agentInstall.on,
  } satisfies Partial<Bridge>);
