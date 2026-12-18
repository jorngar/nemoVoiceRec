// What the web server does with recordings: transcribes them with the same engine and steps
// as the desktop app, and has an AI agent installed on the server write notes.
const fsp = require("node:fs/promises");
const path = require("node:path");
const { spawnBackground } = require("../electron/background.cjs");
const { transcribeRecording, applyTranscript } = require("../electron/transcribe.cjs");
const { ENGINE_VERSION, SPEAKER_MODEL, engineProgram, speechSetup } = require("../electron/speech.cjs");
const { buildPrompt, buildNamesPrompt, parseNames, WORKFLOWS } = require("../electron/summary.cjs");
const { buildKnowledgePrompt, parseKnowledge } = require("../electron/knowledge.cjs");
const { AGENTS, listAgents, runAgent } = require("../electron/agents.cjs");
const { agentsOn } = require("./agents-host.cjs");
const { installKilo } = require("../electron/tools.cjs");
const { writeJSON, readJSON, Problem } = require("./files.cjs");

// Codex can't run without its shell, and its read-only sandbox can still read files. On a
// shared server those are other people's recordings, so a transcript or a question must
// never reach it.
const NOT_SHARED = new Set(["codex"]);

// `host`: agents on the machine itself, when Voices runs in a container (agents-host.cjs).
const hostAgents = () =>
  process.env.VOICES_AGENTS_SOCKET ? agentsOn(process.env.VOICES_AGENTS_SOCKET) : null;

function createWork({ data, speechPaths, runProcess = spawnBackground, agentRunner = runAgent, host = hostAgents() }) {
  const engineDir = path.join(data, "speech", ENGINE_VERSION);
  const paths = speechPaths || {
    engineDir,
    engine: process.env.VOICES_ENGINE || engineProgram(engineDir),
    speakerModel: process.env.VOICES_MODEL || path.join(data, "models", SPEAKER_MODEL.file),
    modelDir: process.env.NEMO_SPEECH_MODEL_DIR || path.join(data, "models"),
  };
  const speech = speechSetup({ paths });
  speech.check();

  // Runs the engine for one job; a cancel stops it at once.
  const engine = (job) => (args, timeout = 30 * 60 * 1000) =>
    new Promise((resolve, reject) => {
      const child = runProcess(paths.engine, args, {
        shell: false,
        env: { ...process.env, NEMO_SPEECH_MODEL_DIR: paths.modelDir, NO_COLOR: "1" },
      });
      let output = "",
        errors = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
      job.onCancel(() => child.kill("SIGTERM"));
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.length > 25e6) child.kill("SIGKILL");
      });
      child.stderr.on("data", (chunk) => (errors = (errors + chunk).slice(-8000)));
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve(output);
        if (!job.cancelled()) console.error("Speech engine:", code, errors.slice(-2000));
        reject(new Error("The speech engine stopped before it finished. Try again; if it keeps happening, the server may need more memory."));
      });
    });

  // The agent is chosen once for the whole server, by an administrator.
  const choiceFile = path.join(data, "server.json");
  async function agentSettings() {
    const saved = await readJSON(choiceFile, {});
    const there = new Map(((await host?.list()) || []).map((a) => [a.id, a.path]));
    const agents = listAgents(saved)
      .filter((a) => !NOT_SHARED.has(a.id))
      .map((a) => (!a.path && there.has(a.id) ? { ...a, path: there.get(a.id), onHost: true } : a));
    const agent =
      agents.find((a) => a.id === saved.agent) ||
      agents.find((a) => a.path) ||
      agents.find((a) => a.id === "kilo");
    return { saved, agents, agent };
  }
  let install = { id: "kilo", state: "idle" },
    installing = null;
  async function ask(library, job, prompt) {
    const { agent } = await agentSettings();
    if (!agent.path)
      throw new Problem(409, `${agent.name} isn't installed on the server yet. An administrator can install it in Settings.`);
    if (agent.onHost) {
      const text = await host.run(agent.id, prompt, (child) => job.onCancel(() => child.kill()));
      return { text, agent: AGENTS[agent.id].name };
    }
    const folder = library.cache(`agent-${require("node:crypto").randomUUID()}`);
    try {
      const text = await agentRunner(agent.id, agent.path, prompt, folder, (child) =>
        job.onCancel(() => child.kill("SIGTERM")),
      );
      return { text, agent: AGENTS[agent.id].name };
    } finally {
      await fsp.rm(folder, { recursive: true, force: true });
    }
  }
  const transcribed = async (library, id) => {
    const item = await library.read(id);
    if (!item.transcribed || !item.turns?.length)
      throw new Problem(409, "Transcribe this recording first.");
    return item;
  };

  return {
    speech,
    async transcribe(library, id, job) {
      if (speech.check().state !== "installed")
        throw new Problem(409, "Transcription isn't installed on the server yet. An administrator can install it in Settings.");
      await library.read(id);
      const { language } = await library.settings();
      const cache = library.cache(id);
      const result = await transcribeRecording({
        source: library.wav(id),
        cache,
        language,
        modelPath: paths.speakerModel,
        run: engine(job),
        isCancelled: job.cancelled,
        report: job.report,
      });
      const item = await library.change(id, (latest) => applyTranscript(latest, result));
      await fsp.rm(cache, { recursive: true, force: true });
      return item;
    },
    async note(library, id, workflow, question, job) {
      if (!Object.hasOwn(WORKFLOWS, workflow)) throw new Problem(400, "Unknown kind of note.");
      const asked = String(question || "").trim().slice(0, 2000);
      if (workflow === "ask" && !asked) throw new Problem(400, "Type a question first.");
      const item = await transcribed(library, id);
      const { summaryLanguage } = await library.settings();
      const { text, agent } = await ask(library, job, buildPrompt(item, summaryLanguage, workflow, asked));
      const note = {
        text,
        language: summaryLanguage,
        createdAt: new Date().toISOString(),
        speakers: item.speakers,
        agent,
        ...(workflow === "ask" ? { question: asked } : {}),
      };
      return library.change(id, (latest) => {
        if (workflow === "summary") latest.summary = note;
        else latest.notes = { ...latest.notes, [workflow]: note };
      });
    },
    // The vault stays in the person's browser; only the pages it chose come with the job, and
    // the plan goes back to it to be written there.
    async knowledge(library, id, context, job) {
      const item = await transcribed(library, id);
      const { summaryLanguage } = await library.settings();
      const { text, agent } = await ask(library, job, buildKnowledgePrompt(item, context, summaryLanguage));
      return { ...parseKnowledge(text, item, context), agent };
    },
    async names(library, id, job) {
      const item = await transcribed(library, id);
      return parseNames((await ask(library, job, buildNamesPrompt(item))).text, item);
    },
    // Where the programs are on the server is only told to administrators.
    async agents(admin) {
      const { agents, agent } = await agentSettings();
      const show = (a) => ({
        id: a.id,
        name: a.name,
        limits: a.limits,
        path: a.path ? (admin ? a.path : "installed") : null,
        ...(a.installable && admin ? { installable: true } : {}),
      });
      return { agent: agent.id, agents: admin ? agents.map(show) : [show(agent)] };
    },
    async chooseAgent(id) {
      const { saved, agents } = await agentSettings();
      if (!agents.some((a) => a.id === id)) throw new Problem(400, "That agent can't be used on a shared server.");
      await writeJSON(choiceFile, { ...saved, agent: id });
    },
    installState: () => install,
    installKilo() {
      installing ||= (async () => {
        const set = (next) => (install = { id: "kilo", ...next });
        set({ state: "installing", done: 0, total: 0 });
        try {
          const { program, version } = await installKilo({
            directory: path.join(data, "tools", "kilo"),
            onProgress: (p) => set({ state: "installing", ...p }),
          });
          const { saved } = await agentSettings();
          await writeJSON(choiceFile, { ...saved, agent: "kilo", agentPaths: { ...saved.agentPaths, kilo: program } });
          set({ state: "installed", version });
        } catch (error) {
          console.error("Installing Kilo Code:", error);
          set({ state: "failed", error: error.message });
        } finally {
          installing = null;
        }
      })();
      return install;
    },
  };
}
module.exports = { createWork, NOT_SHARED };
