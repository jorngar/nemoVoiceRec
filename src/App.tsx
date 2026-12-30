import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AudioLines,
  Search,
  Plus,
  Star,
  Trash2,
  Settings2,
  Upload,
  Mic,
  Play,
  Pause,
  Square,
  RotateCcw,
  RotateCw,
  ChevronDown,
  Download,
  Check,
  X,
  Users,
  FileText,
  ArrowUpRight,
  Headphones,
  LoaderCircle,
  Folder,
  ShieldCheck,
  Sparkles,
  Copy,
  FileDown,
  Video,
} from "lucide-react";
import type {
  SpeechSetup,
  StreamState,
  Unfinished,
  AgentInstall,
  Agent,
  MenuAction,
  Progress,
  Recording,
  RecordSource,
  Settings,
  Turn,
  Workflow,
} from "./types";
import { api, HOSTED, PLACE } from "./storage";
import { shareOptions, startAudio, support, watchSilence, UNPROCESSED } from "./capture";
import { CaptureGuide, guideNeeded } from "./CaptureGuide";
import { AccountSettings, PeopleSettings } from "./People";
import { MadeByUnited, UnitedLink, UnitedMark } from "./United";
import type { Person } from "./hosted";
import { ConnectionsSettings } from "./Connections";
import { AgentServerSettings, ServerAgentPath } from "./AgentServer";
import { InstallAgent } from "./AgentInstall";
import { SpeakersPanel } from "./SpeakersPanel";
import { KnowledgePanel } from "./KnowledgePanel";
import { prepareAudio, clock } from "./audio";
import { demo } from "./demo";
import {
  fileName,
  languageName,
  speakerColor,
  transcriptDocx,
  transcriptText,
} from "./transcript";
// Electron prefixes errors thrown in the main process; show only the message itself.
const readableError = (message: string) =>
  message.replace(/(Error invoking remote method '[^']+': )?(Error: )+/g, "");
const stamp = (date: string) =>
  new Date(date).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
// Bars are memoized; playback progress only moves a clip rect over a second copy,
// so time updates don't rebuild hundreds of SVG nodes.
const Waveform = memo(function Waveform({
  peaks,
  turns,
  duration,
  current,
  onSeek,
  live = false,
}: {
  peaks: number[];
  turns: Turn[];
  duration: number;
  current: number;
  onSeek?: (n: number) => void;
  live?: boolean;
}) {
  const clipId = useId();
  const bars = useMemo(() => {
    const peakScale = live ? 1 : 1 / Math.max(0.001, ...peaks);
    return peaks.map((value, i) => {
      const time = (i / peaks.length) * duration;
      const turn = live
        ? undefined
        : turns.find((t) => t.start <= time && t.end >= time);
      return (
        <rect
          key={i}
          x={(i / peaks.length) * 1000}
          y={60 - Math.max(2, value * peakScale * 49)}
          width="2.4"
          height={Math.max(4, value * peakScale * 98)}
          rx="1.2"
          fill={
            live ? "#d64e46" : turn ? speakerColor(turn.speaker) : "#b9b7b1"
          }
        />
      );
    });
  }, [peaks, turns, duration, live]);
  const playhead = (current / Math.max(duration, 1)) * 1000;
  return (
    <div className={`waveform ${live ? "live" : ""}`}>
      <svg
        viewBox="0 0 1000 120"
        preserveAspectRatio="none"
        role="img"
        aria-label={
          live ? "Live microphone level" : "Audio waveform with speaker colors"
        }
      >
        <line x1="0" y1="60" x2="1000" y2="60" stroke="#e8e5e0" />
        {live ? (
          bars
        ) : (
          <>
            <defs>
              <clipPath id={clipId}>
                <rect x="0" y="0" width={playhead} height="120" />
              </clipPath>
            </defs>
            <g opacity={0.65}>{bars}</g>
            <g clipPath={`url(#${clipId})`}>{bars}</g>
            <line
              x1={playhead}
              x2={playhead}
              y1="0"
              y2="120"
              stroke="#d4544b"
              strokeWidth="1.5"
            />
          </>
        )}
      </svg>
      {onSeek && (
        <input
          aria-label="Seek recording"
          type="range"
          min="0"
          max={duration || 1}
          step="0.1"
          value={current}
          onChange={(e) => onSeek(Number(e.target.value))}
        />
      )}
    </div>
  );
});
const RecordingList = memo(function RecordingList({
  recordings,
  activeId,
  onChoose,
  onMenu,
}: {
  recordings: Recording[];
  activeId?: string;
  onChoose: (id: string) => void;
  onMenu: (recording: Recording, x: number, y: number) => void;
}) {
  return recordings.map((r) => (
    <button
      className={`recording-item ${activeId === r.id ? "active" : ""}`}
      key={r.id}
      onClick={() => onChoose(r.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(r, e.clientX, e.clientY);
      }}
    >
      <span className="recording-title">
        {r.title}
        {r.favorite && <Star size={11} fill="currentColor" />}
      </span>
      <span className="recording-meta">
        <span>{stamp(r.createdAt)}</span>
        <span>{clock(r.duration)}</span>
      </span>
      <span className="recording-caption">
        {r.transcribed ? (
          <>
            <span className="tiny-dots">
              {Object.keys(r.speakers)
                .slice(0, 3)
                .map((s) => (
                  <i key={s} style={{ background: speakerColor(s) }} />
                ))}
            </span>
            {
              Object.keys(r.speakers).filter((s) => s.startsWith("speaker"))
                .length
            }{" "}
            speakers
          </>
        ) : (
          <>
            <span className="plain-dot" />
            Audio recording
          </>
        )}
      </span>
    </button>
  ));
});
const TranscriptTurn = memo(function TranscriptTurn({
  turn: t,
  name,
  isCurrent,
  onSeek,
}: {
  turn: Turn;
  name?: string;
  isCurrent: boolean;
  onSeek: (time: number) => void;
}) {
  return (
    <button
      className={`transcript-turn ${isCurrent ? "current" : ""} ${t.speaker === "overlap" ? "overlapping" : ""}`}
      onClick={() => onSeek(t.start)}
    >
      <time>{clock(t.start)}</time>
      <div className="turn-body">
        <div
          className="speaker-name"
          style={{ color: speakerColor(t.speaker) }}
        >
          <span
            className="speaker-marker"
            style={{ background: speakerColor(t.speaker) }}
          />
          {name || "Unassigned"}
          {t.speaker === "overlap" && <small>Attribution uncertain</small>}
        </div>
        <p>{t.text}</p>
      </div>
    </button>
  );
});
// Minimal Markdown for agent output: headings, bullets, numbered items, **bold**, `code`.
// Rendered as React text, so nothing in the summary is interpreted as HTML.
function inline(text: string) {
  return text
    .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
    .map((part, i) =>
      part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
        <strong key={i}>{part.slice(2, -2)}</strong>
      ) : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
        <code key={i}>{part.slice(1, -1)}</code>
      ) : (
        part
      ),
    );
}
function Markdown({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const Tag = list.ordered ? "ol" : "ul";
    blocks.push(
      <Tag key={blocks.length}>
        {list.items.map((item, i) => (
          <li key={i}>{inline(item)}</li>
        ))}
      </Tag>,
    );
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const bullet = /^[-*•]\s+(.*)$/.exec(line),
      numbered = /^\d+[.)]\s+(.*)$/.exec(line),
      heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      const ordered = !!numbered;
      if (list && list.ordered !== ordered) flush();
      list ||= { ordered, items: [] };
      list.items.push((bullet || numbered)![1]);
      continue;
    }
    flush();
    if (!line) continue;
    if (heading)
      blocks.push(
        heading[1].length <= 2 ? (
          <h3 key={blocks.length}>{inline(heading[2])}</h3>
        ) : (
          <h4 key={blocks.length}>{inline(heading[2])}</h4>
        ),
      );
    else blocks.push(<p key={blocks.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="markdown">{blocks}</div>;
}
const WORKFLOWS: { id: Workflow; label: string; write: string }[] = [
  { id: "summary", label: "Summary", write: "Summarise" },
  { id: "minutes", label: "Minutes", write: "Write minutes" },
  { id: "actions", label: "Action items", write: "List action items" },
  { id: "email", label: "Follow-up email", write: "Draft email" },
  { id: "ask", label: "Ask a question", write: "Ask" },
];
const noteOf = (recording: Recording, workflow: Workflow) =>
  workflow === "summary" ? recording.summary : recording.notes?.[workflow];
const SummaryPanel = memo(function SummaryPanel({
  recording,
  running,
  otherRunning,
  agent,
  agents,
  onAgent,
  languages,
  summaryLanguage,
  onLanguage,
  onWrite,
  onCancel,
  onCopy,
  install,
  onInstall,
  onCancelInstall,
  me,
  onKnowledgeBusy,
  onRecording,
  onNotice,
  onError,
}: {
  me?: string;
  onKnowledgeBusy: (busy: boolean) => void;
  onRecording: (next: Recording) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  install: AgentInstall | null;
  onInstall: (id: string) => void;
  onCancelInstall: () => void;
  recording: Recording;
  running: Workflow | "knowledge" | null;
  otherRunning: boolean;
  agent?: Agent;
  agents: Agent[];
  onAgent: (id: string) => void;
  languages: string[];
  summaryLanguage: string;
  onLanguage: (code: string) => void;
  onWrite: (workflow: Workflow, question: string) => void;
  onCancel: () => void;
  onCopy: (text: string) => void;
}) {
  const [workflow, setWorkflow] = useState<Workflow | "knowledge">("summary"),
    [question, setQuestion] = useState("");
  const knowledge = workflow === "knowledge";
  const flow = WORKFLOWS.find((w) => w.id === workflow) || WORKFLOWS[0];
  const note = knowledge ? undefined : noteOf(recording, workflow);
  const available = !!api.summarize && !recording.demo;
  const name = agent?.name || "your agent";
  const asking = workflow === "ask";
  const blocked =
    !available ||
    otherRunning ||
    !!running ||
    !agent?.path ||
    (asking && !question.trim());
  const renamed =
    note &&
    JSON.stringify(note.speakers) !== JSON.stringify(recording.speakers);
  return (
    <div className="summary-panel">
      <div className="section-intro">
        <h2>The conversation, in short.</h2>
        <p>
          {name === "your agent" ? "Your own agent" : name} writes notes that
          keep track of who said what, and translates when needed.{" "}
          {agent?.server
            ? `Only the transcript text is sent, over SSH to ${agent.server}, where ${name} runs with the model it is set up to use.`
            : "Only the transcript text is sent, to the model it is set up to use."}{" "}
          {agent?.limits}
        </p>
      </div>
      <div className="workflow-tabs" role="tablist" aria-label="Kind of note">
        {WORKFLOWS.map((w) => (
          <button
            key={w.id}
            role="tab"
            aria-selected={workflow === w.id}
            className={workflow === w.id ? "active" : ""}
            onClick={() => setWorkflow(w.id)}
          >
            {w.label}
            {noteOf(recording, w.id) && <span aria-label="written" />}
          </button>
        ))}
        {api.knowledgePlan && (
          <button
            role="tab"
            aria-selected={knowledge}
            className={knowledge ? "active" : ""}
            onClick={() => setWorkflow("knowledge")}
          >
            Knowledge base
            {recording.knowledge && <span aria-label="added" />}
          </button>
        )}
      </div>
      {asking && (
        <form
          className="ask-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!blocked) onWrite(workflow, question);
          }}
        >
          <input
            aria-label="Question about this recording"
            placeholder="What did we decide about the launch date?"
            value={question}
            maxLength={2000}
            disabled={!available || !!running}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </form>
      )}
      <div className="summary-controls">
        {available && agents.length > 0 && (
          <label>
            Written by
            <select
              className="language-select agent-select"
              value={agent?.id || ""}
              disabled={!!running}
              onChange={(e) => onAgent(e.target.value)}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.path ? "" : " (not found)"}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Written in
          <select
            className="language-select"
            value={summaryLanguage}
            disabled={!available || !!running}
            onChange={(e) => onLanguage(e.target.value)}
          >
            <option value="original">Same as the recording</option>
            {languages
              .map((code) => [code, languageName(code)])
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        {knowledge ? null : running === workflow ? (
          <button className="text-button" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button
            className="secondary-button"
            disabled={blocked}
            onClick={() => onWrite(workflow, question)}
          >
            <Sparkles size={15} />
            {note && !asking ? `${flow.write} again` : flow.write}
            {agent ? ` with ${agent.name}` : ""}
          </button>
        )}
      </div>
      {knowledge && available && agent?.path ? (
        <KnowledgePanel
          recording={recording}
          agent={agent}
          blocked={otherRunning || (!!running && running !== "knowledge")}
          me={me}
          onBusy={onKnowledgeBusy}
          onRecording={onRecording}
          onNotice={onNotice}
          onError={onError}
        />
      ) : running === workflow ? (
        <div className="summary-running">
          <LoaderCircle className="spin" size={18} />
          {name === "your agent" ? "Your agent" : name} is reading the
          transcript… long recordings can take a few minutes.
        </div>
      ) : note ? (
        <>
          <div className="summary-meta">
            <span>
              {note.language === "original"
                ? "In the recording's language"
                : languageName(note.language)}{" "}
              · {new Date(note.createdAt).toLocaleString()}
              {note.agent ? ` · ${note.agent}` : ""}
            </span>
            <button className="text-button" onClick={() => onCopy(note.text)}>
              <Copy size={13} /> Copy
            </button>
          </div>
          {renamed && (
            <p className="subtle-note">
              Speaker names changed after this was written. Write it again to
              use the new names.
            </p>
          )}
          {note.question && <p className="asked">{note.question}</p>}
          <Markdown text={note.text} />
        </>
      ) : !available ? (
        <p className="subtle-note">
          Notes are written by your own agent (Hermes, Claude Code, Codex,
          Antigravity or Codewhale) in the desktop app.
        </p>
      ) : (
        !agent?.path &&
        (agent?.installable ? (
          <InstallAgent
            agent={agent}
            install={install}
            onInstall={() => onInstall(agent.id)}
            onCancel={onCancelInstall}
          />
        ) : (
          <p className="subtle-note">
            {agent?.name || "An agent"}{" "}
            {agent?.server
              ? `wasn’t found on ${agent.server}. Check the connection in Settings, or enter where it is there.`
              : HOSTED
                ? "isn’t installed on the server yet. Ask your administrator."
                : "isn’t installed on this computer. Choose another agent above, or point Voices to its program in Settings."}
          </p>
        ))
      )}
    </div>
  );
});
// Counts up on its own so a long step reads as working, without re-rendering the transcript.
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{clock((now - since) / 1000)} elapsed · </>;
}
// In-page right-click menu for the browser version (the desktop app uses a native menu).
function RecordingMenu({
  recording,
  x,
  y,
  onAction,
  onClose,
}: {
  recording: Recording;
  x: number;
  y: number;
  onAction: (action: MenuAction) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      onClose();
    };
    window.addEventListener("keydown", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("resize", close);
    };
  }, [onClose]);
  const ready = recording.transcribed && recording.turns.length > 0;
  const items: [MenuAction, string][] = [
    ...(ready
      ? ([
          ["copy-transcript", "Copy transcript"],
          ["download-docx", "Download transcript as Word"],
        ] as [MenuAction, string][])
      : []),
    ...(recording.summary
      ? ([["copy-summary", "Copy summary"]] as [MenuAction, string][])
      : []),
    [
      "favorite",
      recording.favorite ? "Remove from favorites" : "Add to favorites",
    ],
    ["export-audio", "Export audio"],
    ["delete", recording.deleted ? "Restore" : "Delete"],
  ];
  return (
    <div
      className="context-backdrop"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        className="context-menu"
        role="menu"
        style={{
          left: Math.min(x, window.innerWidth - 230),
          top: Math.min(y, window.innerHeight - items.length * 32 - 16),
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {items.map(([action, label]) => (
          <button key={action} role="menuitem" onClick={() => onAction(action)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
const megabytes = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;
// What Settings says about transcription.
function speechStatus(speech: SpeechSetup | null) {
  if (!window.voices && !HOSTED) return "Transcription runs in the desktop app.";
  if (HOSTED && !api.installSpeech && speech?.state === "missing")
    return "Transcription isn’t installed on the server yet. Ask your administrator.";
  if (!speech || speech.state === "checking") return "Checking transcription…";
  if (speech.state === "missing")
    return "Transcription isn’t installed yet: it needs NVIDIA’s speech engine and models, a one-time 1.5 GB download.";
  if (speech.state === "installing")
    return speech.verifying
      ? `Installing transcription (${speech.step} of ${speech.steps}): checking ${speech.name}…`
      : `Installing transcription (${speech.step} of ${speech.steps}): ${percent(speech)}%`;
  if (speech.state === "failed")
    return `Installing transcription didn’t finish. ${speech.error}`;
  return "Transcription is ready";
}
const percent = (s: { done: number; total: number }) =>
  s.total ? Math.floor((100 * s.done) / s.total) : 0;
// While transcription installs, or when installing it didn't finish.
function SpeechBanner({
  speech,
  onRetry,
  onCancel,
}: {
  speech: SpeechSetup | null;
  onRetry: () => void;
  onCancel: () => void;
}) {
  if (speech?.state === "installing")
    return (
      <div className="setup-banner" role="status">
        <LoaderCircle className="spin" size={14} />
        <div>
          <span>
            {speech.verifying
              ? `Installing transcription (${speech.step} of ${speech.steps}): checking ${speech.name}…`
              : `Installing transcription (${speech.step} of ${speech.steps}): downloading ${speech.name}, ${percent(speech)}% of ${megabytes(speech.total)}.`}{" "}
            You can record meanwhile.
          </span>
          {/* A fresh bar for each step, so it doesn't slide back from the last one. */}
          <div className="setup-bar" key={speech.step}>
            <i style={{ width: `${percent(speech)}%` }} />
          </div>
        </div>
        <button className="text-button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    );
  if (speech?.state === "failed")
    return (
      <div className="setup-banner failed" role="alert">
        <span>Installing transcription didn’t finish. {speech.error}</span>
        <button className="text-button" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  return null;
}
// Text appears piece by piece while transcribing; speakers are attached at the end.
function TranscribingView({
  progress,
  current,
  onSeek,
}: {
  progress?: Progress;
  current: number;
  onSeek: (time: number) => void;
}) {
  const fraction =
    progress?.total && progress.done !== undefined
      ? Math.min(1, progress.done / progress.total)
      : 0;
  const turns = progress?.turns || [];
  return (
    <div className="transcribing">
      <div className="transcribing-status">
        <LoaderCircle className="spin" size={16} />
        <div>
          <strong>
            {progress?.message || "Starting transcription…"}
          </strong>
          <span>
            {progress?.started && <Elapsed since={progress.started} />}
            {progress?.total
              ? `${clock(progress.done || 0)} of ${clock(progress.total)} · `
              : ""}
            {HOSTED
              ? "Runs on your Voices server, so you can close this tab. "
              : PLACE === "this Mac"
                ? "Runs quietly in the background and pauses if your Mac gets warm. "
                : "Runs quietly in the background. "}
            Finished parts are kept if you cancel.
          </span>
          <div className="transcribing-bar">
            <i style={{ width: `${fraction * 100}%` }} />
          </div>
        </div>
        <button className="text-button" onClick={() => api.cancel()}>
          Cancel
        </button>
      </div>
      <div className="transcript-content">
        {turns.map((t, i) => (
          <TranscriptTurn
            key={`${t.start}-${i}`}
            turn={t}
            name="Speaker identified when finished"
            isCurrent={current >= t.start && current < t.end}
            onSeek={onSeek}
          />
        ))}
      </div>
    </div>
  );
}
// `person`: who is signed in, on the web version with a server.
export default function App({ person }: { person?: Person } = {}) {
  const [items, setItems] = useState<Recording[]>([]),
    [selected, setSelected] = useState<string | null>(null),
    [folder, setFolder] = useState("all"),
    [query, setQuery] = useState("");
  const [showDemo, setShowDemo] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(false),
    [settings, setSettings] = useState<Settings | null>(null),
    [languages, setLanguages] = useState<string[]>([]),
    [engineReady, setEngineReady] = useState(false),
    [speech, setSpeech] = useState<SpeechSetup | null>(null),
    [agentInstall, setAgentInstall] = useState<AgentInstall | null>(null);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState<string | null>(null),
    [progress, setProgress] = useState<Progress>({ message: "" }),
    [saving, setSaving] = useState(false);
  const [capture, setCapture] = useState<"idle" | "recording" | "paused">(
      "idle",
    ),
    [elapsed, setElapsed] = useState(0),
    [livePeaks, setLivePeaks] = useState<number[]>(Array(160).fill(0.015));
  const [playing, setPlaying] = useState(false),
    [current, setCurrent] = useState(0),
    [speed, setSpeed] = useState(1),
    [tab, setTab] = useState("transcript"),
    [speakerFilter, setSpeakerFilter] = useState("all"),
    [transcriptSearch, setTranscriptSearch] = useState(""),
    [exportOpen, setExportOpen] = useState(false),
    [renaming, setRenaming] = useState(false),
    [summarizing, setSummarizing] = useState<{
      id: string;
      workflow: Workflow | "knowledge";
    } | null>(null),
    [menu, setMenu] = useState<{
      recording: Recording;
      x: number;
      y: number;
    } | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null),
    fileRef = useRef<HTMLInputElement>(null),
    media = useRef<MediaRecorder | null>(null),
    stream = useRef<MediaStream | null>(null),
    audioContext = useRef<AudioContext | null>(null),
    frame = useRef(0),
    chunks = useRef<Blob[]>([]),
    captureRef = useRef(capture),
    // The call being recorded, and the chain of writes that keeps its audio in order.
    callRef = useRef<{ id: string; saved: Promise<void> } | null>(null),
    shareAgain = useRef<(() => Promise<void>) | null>(null),
    // The mix of this computer's sound and the microphone, while recording.
    mixerRef = useRef<AudioContext | null>(null);
  // The web version: the guide before sharing, sound that is no longer shared, pieces
  // waiting for the connection, and recordings that were interrupted.
  const [guide, setGuide] = useState<"New recording" | "Call" | null>(null),
    [shareLost, setShareLost] = useState(false),
    // The browser stopped the mix and wouldn't start it again by itself.
    [mixStopped, setMixStopped] = useState(false),
    [late, setLate] = useState<StreamState>({ late: false }),
    [unfinished, setUnfinished] = useState<Unfinished[]>([]);
  const [callOpen, setCallOpen] = useState(false),
    [callLink, setCallLink] = useState(""),
    [callSignIn, setCallSignIn] = useState(false),
    // What the current recording hears, whether it goes to disk as it arrives (so it can
    // run for eight hours instead of one), and whether it is the notetaker window's call.
    [listening, setListening] = useState<{
      heard: string;
      disk: boolean;
      notetaker: boolean;
    } | null>(null);
  const active = showDemo ? demo : items.find((r) => r.id === selected);
  const activeRef = useRef(active);
  activeRef.current = active;
  const searchText = useMemo(
    () =>
      new Map(
        items.map((r) => [
          r,
          `${r.title} ${r.turns.map((t) => t.text).join(" ")}`.toLowerCase(),
        ]),
      ),
    [items],
  );
  const filtered = useMemo(
    () =>
      items.filter(
        (r) =>
          (folder === "trash"
            ? r.deleted
            : !r.deleted && (folder !== "favorites" || r.favorite)) &&
          searchText.get(r)!.includes(query.toLowerCase()),
      ),
    [items, searchText, folder, query],
  );
  useEffect(() => {
    api
      .list()
      .then((r) => {
        setItems(r);
        setSelected(r.find((i) => !i.deleted)?.id || null);
      })
      .catch((e) => setError(e.message));
    api.status().then((s) => {
      setEngineReady(s.ready);
      if (s.speech) setSpeech(s.speech);
    });
    // Needed before the first recording: it says what a new recording hears.
    api
      .settings()
      .then(setSettings)
      .catch(() => {});
    return api.onProgress((update) =>
      setProgress((previous) => ({ ...previous, ...update })),
    );
  }, []);
  useEffect(
    () =>
      api.onSpeechState?.((state) => {
        setSpeech(state);
        setEngineReady(state.state === "installed");
      }),
    [],
  );
  useEffect(() => api.onStreamState?.(setLate), []);
  useEffect(() => {
    void api.unfinished?.().then(setUnfinished, () => {});
    // A transcription that was already going on when this page was opened.
    void api.transcribing?.().then(
      (id) => {
        if (id) void transcribeRecording(id);
      },
      () => {},
    );
  }, []);
  const installSpeech = () => void api.installSpeech?.().then(setSpeech);
  useEffect(() => api.onAgentInstall?.(setAgentInstall), []);
  const installAgent = (id: string) =>
    void api
      .installAgent?.(id)
      .then(setSettings)
      .catch(() => {});
  const cancelAgentInstall = () => void api.cancelAgentInstall?.();
  useEffect(() => {
    captureRef.current = capture;
    if (capture !== "recording") return;
    const interval = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(interval);
  }, [capture]);
  useEffect(() => {
    // Microphone-only recordings are held in memory until saved; the rest go to disk.
    const disk = !!listening?.disk;
    const limit = disk ? 8 * 3600 - 10 : 3590;
    if (elapsed >= limit && capture !== "idle") {
      media.current?.stop();
      setNotice(
        `${disk ? "Eight" : "One"}-hour limit reached. Your recording is being saved.`,
      );
    }
  }, [elapsed, capture, listening]);
  useEffect(
    () =>
      api.onCallClosed?.((id) => {
        if (callRef.current?.id === id && media.current?.state !== "inactive")
          media.current?.stop();
      }),
    [],
  );
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (captureRef.current !== "idle") {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);
  useEffect(() => {
    setCurrent(0);
    setPlaying(false);
    setSpeakerFilter("all");
    setRenaming(false);
    setExportOpen(false);
    const player = audioRef.current;
    player?.pause();
    let cancelled = false,
      url = "";
    if (active && !active.demo && api.audioUrl && player) {
      player.src = api.audioUrl(active.id);
      player.playbackRate = speed;
    } else if (active && !active.demo)
      api
        .audio(active.id)
        .then((bytes) => {
          if (cancelled) return;
          url = URL.createObjectURL(
            new Blob([bytes as BlobPart], { type: "audio/wav" }),
          );
          if (player) {
            player.src = url;
            player.playbackRate = speed;
          }
        })
        .catch((e) => setError(e.message));
    else if (player) player.removeAttribute("src");
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [active?.id]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  async function patch(changes: Partial<Recording>) {
    if (active) await patchRecording(active, changes);
  }
  async function patchRecording(
    previous: Recording,
    changes: Partial<Recording>,
  ) {
    if (previous.demo) return;
    setItems((prev) =>
      prev.map((r) => (r.id === previous.id ? { ...r, ...changes } : r)),
    );
    try {
      await api.update(previous.id, changes);
    } catch (e) {
      setItems((prev) =>
        prev.map((r) => (r.id === previous.id ? previous : r)),
      );
      setError(String(e));
    }
  }
  const choose = useCallback((id: string) => {
    setShowDemo(false);
    setSelected(id);
  }, []);
  async function openSettings() {
    setSettings(await api.settings());
    if (api.languages && !languages.length) setLanguages(await api.languages());
    setSettingsOpen(true);
  }
  async function saveBlob(blob: Blob, title: string) {
    setSaving(true);
    try {
      const prepared = await prepareAudio(blob);
      if (prepared.duration < 0.2)
        throw new Error("Record a little longer before saving.");
      const item: Recording = {
        id: crypto.randomUUID(),
        title,
        createdAt: new Date().toISOString(),
        duration: prepared.duration,
        peaks: prepared.peaks,
        favorite: false,
        deleted: false,
        turns: [],
        speakers: {},
      };
      // The desktop app receives the audio in one message, which limits its size; the web
      // version stores the Blob as it is.
      if (window.voices && prepared.audio.size > 150e6)
        throw new Error(
          "This recording is too long to convert inside the window (about 75 minutes is the most). Install FFmpeg, or convert the file to M4A or WAV, and import it again.",
        );
      added(
        await api.save(
          item,
          window.voices ? await prepared.audio.arrayBuffer() : prepared.audio,
        ),
      );
    } catch (e) {
      setError(`Could not save audio: ${e instanceof Error ? e.message : e}`);
    } finally {
      setSaving(false);
    }
  }
  function added(item: Recording) {
    setItems((prev) => [item, ...prev]);
    choose(item.id);
    setFolder("all");
    setNotice(`Recording saved on ${PLACE}`);
  }
  // The desktop app converts imports on disk; the in-renderer decoder is only a fallback.
  async function importFile(file: File) {
    const title = file.name.replace(/\.[^.]+$/, "");
    if (api.importFile) {
      setSaving(true);
      try {
        const item = await api.importFile(file, title);
        if (item) return added(item);
        // null: no converter on this computer can read the file, so decode it in the window.
      } catch (e) {
        return setError(
          `Could not save audio: ${e instanceof Error ? e.message : e}`,
        );
      } finally {
        setSaving(false);
      }
    }
    await saveBlob(file, title);
  }
  // What "New recording" hears. The desktop app records this computer's sound with the
  // microphone unless the user chose the microphone alone; the browser asks each time which
  // tab or screen to share, so there the microphone alone is the default.
  const recordSource: RecordSource =
    settings?.recordSource || (window.voices ? "computer" : "microphone");
  // Starts recording. "computer": what this computer plays (everyone in an online call, in
  // any app) mixed with the microphone, so remote voices are kept even on headphones.
  // "microphone": the microphone alone. A link: joins that call in Voices' own window and
  // records the window. In the desktop app, all but microphone-only recordings are written to
  // disk as they arrive. If one of the two sources of a "computer" recording can't be heard,
  // recording goes on with the other and the banner says what is missing.
  async function startRecording(
    how: RecordSource | { link: string },
    name = "New recording",
  ) {
    setError("");
    let call: { id: string; service: string; computer?: boolean } | null = null;
    // Everything opened here, so it can all be closed when recording ends or fails.
    const sources: MediaStream[] = [];
    let mixer: AudioContext | null = null;
    let quiet = () => {};
    const release = () => {
      quiet();
      shareAgain.current = null;
      mixerRef.current = null;
      setShareLost(false);
      setMixStopped(false);
      sources.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      void mixer?.close();
    };
    const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
    const microphone = async () => {
      if (!(await api.microphone()))
        throw new Error(
          "Microphone access is off. Enable it for Voices in System Settings → Privacy & Security → Microphone.",
        );
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      sources.push(mic);
      return mic;
    };
    // The desktop app decides what is captured (setDisplayMediaRequestHandler in the main
    // process); a browser asks the user, who picks the tab or screen with the call. On Linux
    // the sound must be unprocessed: Chromium's automatic gain control would turn down the
    // system's own input for it (to 8%, and leave it there), which records silence.
    const played = async () => {
      const display = await navigator.mediaDevices.getDisplayMedia(
        window.voices
          ? { audio: /Linux/.test(navigator.userAgent) ? UNPROCESSED : true, video: true }
          : shareOptions(support().reach),
      );
      sources.push(display);
      display.getVideoTracks().forEach((t) => t.stop());
      if (!display.getAudioTracks().length)
        throw new Error(
          window.voices
            ? "Voices could not capture the call's sound."
            : "no sound was shared",
        );
      // "Stop sharing" in the browser, or closing the shared tab, ends the sound here while
      // the recording goes on.
      display.getAudioTracks()[0].addEventListener("ended", () => {
        if (captureRef.current === "idle") return;
        setShareLost(true);
        setError("");
      });
      return new MediaStream(display.getAudioTracks());
    };
    const mac = /Mac/.test(navigator.userAgent);
    const computerMissing = (detail: string) =>
      `This computer’s sound isn’t being recorded (${detail}), so people in an online call may be missing. ${
        !window.voices
          ? support().reach === "everything"
            ? "To hear them, stop and start again, choose Entire screen and turn on “Also share system audio”."
            : "To hear them, stop and start again, choose the tab with the call and turn on “Also share tab audio”."
          : mac
            ? "Allow Voices in System Settings → Privacy & Security → Screen & System Audio Recording, then open Voices again."
            : "Check that sound is playing on this computer."
      }`;
    let warning = "";
    try {
      audioRef.current?.pause();
      let input: MediaStream, heard: string;
      setShareLost(false);
      if (how === "computer") {
        if (window.voices && api.listenToCall) call = await api.listenToCall();
        const parts: MediaStream[] = [],
          problems: string[] = [];
        let mine = false;
        if (call?.computer === false)
          problems.push(computerMissing("permission is off"));
        else
          try {
            parts.push(await played());
          } catch (e) {
            problems.push(computerMissing(reason(e)));
          }
        try {
          parts.push(await microphone());
          mine = true;
        } catch (e) {
          problems.push(`Your microphone isn’t being recorded: ${reason(e)}`);
        }
        if (!parts.length) throw new Error(problems.join(" "));
        const context = (mixer = new AudioContext());
        // A browser may start it paused, which would record silence.
        if (!(await startAudio(context)))
          throw new Error(
            window.voices
              ? "Voices couldn’t start its sound processing, so nothing would be recorded. Try again; if it keeps happening, restart Voices."
              : "Your browser didn’t start its sound processing, so nothing would be recorded. Try again; if it keeps happening, close other busy tabs or apps, or restart the browser.",
          );
        mixerRef.current = context;
        // If the browser stops the mix while recording (its audio system restarting, say),
        // start it again; if it won't, the banner asks for a click, which lets it.
        context.addEventListener("statechange", () => {
          if (captureRef.current === "idle" || context.state === "closed") return;
          if (context.state === "running") return setMixStopped(false);
          void startAudio(context, 3000).then((running) => {
            if (!running && mixerRef.current === context) setMixStopped(true);
          });
        });
        const mixed = context.createMediaStreamDestination();
        for (const part of parts)
          context.createMediaStreamSource(part).connect(mixed);
        input = mixed.stream;
        if (!window.voices) {
          // Shares again into the same recording, after sharing stopped or went wrong.
          shareAgain.current = async () => {
            const again = await played();
            context.createMediaStreamSource(again).connect(mixed);
            setShareLost(false);
            setError("");
            setListening((l) => l && { ...l, heard: "THIS COMPUTER AND YOUR MICROPHONE" });
          };
          if (parts.length === 2 || !mine)
            quiet = watchSilence(context, parts[0], () => {
              // A stopped mix hears nothing either; that has its own banner.
              if (captureRef.current !== "idle" && context.state === "running")
                setError(
                  support().reach === "everything"
                    ? "Voices hasn’t heard anything from this computer yet. If people are talking, check that “Also share system audio” was on, and on a Mac that your browser is allowed under Screen & System Audio Recording."
                    : "Voices hasn’t heard anything from the shared tab yet. If people are talking, you may have shared another tab.",
                );
            });
          if (parts.length === 1 && mine) setShareLost(true);
        }
        heard =
          parts.length === 2
            ? "THIS COMPUTER AND YOUR MICROPHONE"
            : mine
              ? "YOUR MICROPHONE"
              : "THIS COMPUTER";
        warning = problems.join(" ");
      } else if (typeof how === "object") {
        if (!api.joinCall) throw new Error("Calls need the desktop app.");
        call = await api.joinCall(how.link, callSignIn);
        input = await played();
        heard = "THE CALL";
      } else {
        input = await microphone();
        heard = "YOUR MICROPHONE";
      }
      // The web version sends every recording to its server as it happens. Asked for only
      // now: a browser lets a page ask what to share just after a click, not later.
      if (!window.voices && api.listenToCall) call = await api.listenToCall();
      stream.current = input;
      // Speech needs far less than the browser's default, and this has to go up the line.
      const recorder = new MediaRecorder(
        input,
        HOSTED ? { audioBitsPerSecond: 64000 } : undefined,
      );
      media.current = recorder;
      chunks.current = [];
      const joined = call && { ...call, saved: Promise.resolve() };
      callRef.current = joined;
      setListening({
        heard,
        disk: !!joined,
        notetaker: typeof how === "object",
      });
      recorder.ondataavailable = (e) => {
        if (!e.data.size) return;
        if (!joined) return void chunks.current.push(e.data);
        joined.saved = joined.saved
          .then(async () =>
            api.callAudio!(joined.id, await e.data.arrayBuffer()),
          )
          .catch((error) => {
            if (recorder.state === "inactive") return;
            setError(`Could not save the recording: ${error.message}`);
            recorder.stop();
          });
      };
      recorder.onerror = () => {
        setError(
          `Recording stopped unexpectedly. Saving the audio captured so far.`,
        );
        if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.onstop = () => {
        release();
        cancelAnimationFrame(frame.current);
        void audioContext.current?.close();
        setCapture("idle");
        setListening(null);
        void api.recording(false);
        const day = new Date().toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
        });
        const title =
          typeof how === "object" && joined
            ? `${joined.service} call ${day}`
            : `${name} ${day}`;
        if (!joined)
          return void saveBlob(
            new Blob(chunks.current, { type: recorder.mimeType }),
            title,
          );
        callRef.current = null;
        setSaving(true);
        joined.saved
          .then(() => api.finishCall!(joined.id, title))
          .then((item) => item && added(item))
          .catch((e) => setError(`Could not save the recording: ${e.message}`))
          .finally(() => setSaving(false));
      };
      const context = new AudioContext();
      audioContext.current = context;
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(input).connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let last = 0;
      const tick = (time: number) => {
        if (time - last > 65 && captureRef.current === "recording") {
          analyser.getByteTimeDomainData(data);
          const level = Math.max(
            ...Array.from(data, (v) => Math.abs(v - 128) / 128),
          );
          setLivePeaks((p) => [...p.slice(1), Math.max(0.02, level)]);
          last = time;
        }
        frame.current = requestAnimationFrame(tick);
      };
      frame.current = requestAnimationFrame(tick);
      setElapsed(0);
      setLivePeaks(Array(160).fill(0.015));
      setCapture("recording");
      await api.recording(true);
      recorder.start(1000);
      if (warning) setError(warning);
    } catch (e) {
      release();
      if (call) void api.finishCall?.(call.id, "", true).catch(() => {});
      callRef.current = null;
      setListening(null);
      setCapture("idle");
      setError(reason(e));
    }
  }
  // "New recording". A browser asks what to share, so the first times a guide says what to
  // choose there; the desktop app just starts.
  function record() {
    if (recordSource === "computer" && !window.voices && guideNeeded())
      setGuide("New recording");
    else void startRecording(recordSource);
  }
  async function keepUnfinished(item: Unfinished, keep: boolean) {
    setUnfinished((all) => all.filter((u) => u.id !== item.id));
    try {
      const day = new Date(item.startedAt).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
      const saved = await api.finishCall!(
        item.id,
        `Interrupted recording ${day}`,
        !keep,
      );
      if (saved) added(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  async function removeForever(recording: Recording) {
    if (
      !confirm(
        `Delete “${recording.title}” forever? Its audio, transcript and notes are erased from the server. This can’t be undone.`,
      )
    )
      return;
    try {
      await api.remove!(recording.id);
      setItems((prev) => prev.filter((r) => r.id !== recording.id));
      setSelected(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function pauseRecording() {
    if (capture === "recording") {
      media.current?.pause();
      setCapture("paused");
    } else {
      media.current?.resume();
      setCapture("recording");
    }
  }
  async function transcribe() {
    if (active && !active.demo) await transcribeRecording(active.id);
  }
  async function transcribeRecording(id: string) {
    setError("");
    setBusy(id);
    setProgress({
      id,
      message: "Starting transcription…",
      started: Date.now(),
    });
    try {
      const result = await api.transcribe(id);
      setItems((prev) => prev.map((r) => (r.id === id ? result : r)));
      setNotice("Transcript ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }
  const seek = useCallback((time: number) => {
    setCurrent(time);
    if (audioRef.current && !activeRef.current?.demo)
      audioRef.current.currentTime = time;
  }, []);
  async function togglePlayback() {
    if (!audioRef.current || active?.demo) return;
    try {
      if (playing) audioRef.current.pause();
      else await audioRef.current.play();
    } catch (e) {
      setError(`Could not play recording: ${e}`);
    }
  }
  async function writeNote(workflow: Workflow, question: string) {
    if (!active || !api.summarize) return;
    const id = active.id;
    setError("");
    setSummarizing({ id, workflow });
    try {
      const result = await api.summarize(id, workflow, question);
      setItems((prev) => prev.map((r) => (r.id === id ? result : r)));
      setNotice(
        `${WORKFLOWS.find((w) => w.id === workflow)!.label.replace("Ask a question", "Answer")} ready`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSummarizing(null);
    }
  }
  async function chooseAgent(id: string) {
    try {
      const next = await api.setAgent?.(id);
      if (next) setSettings(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  async function chooseSummaryLanguage(code: string) {
    const next = await api.setSummaryLanguage?.(code);
    if (next) setSettings(next);
  }
  useEffect(() => {
    if (tab !== "summary") return;
    if (!settings) void api.settings().then(setSettings);
    if (api.languages && !languages.length)
      void api.languages().then(setLanguages);
  }, [tab]);
  async function exportRecording(kind: string, target = active) {
    if (!target) return;
    setExportOpen(false);
    try {
      const data =
        kind === "docx"
          ? await transcriptDocx(target)
          : kind === "md"
            ? `# ${target.title}\n\n${target.summary?.text || ""}\n`
            : kind === "json"
              ? JSON.stringify(
                  {
                    title: target.title,
                    speakers: target.speakers,
                    turns: target.turns,
                  },
                  null,
                  2,
                )
              : transcriptText(target);
      if (await api.export(target.id, kind, data))
        setNotice(kind === "docx" ? "Word document saved" : "Export saved");
    } catch (e) {
      setError(`Could not export: ${e instanceof Error ? e.message : e}`);
    }
  }
  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(message);
    } catch (e) {
      setError(`Could not copy: ${e instanceof Error ? e.message : e}`);
    }
  }
  function runMenuAction(target: Recording, action: MenuAction) {
    setMenu(null);
    if (action === "copy-transcript")
      void copyText(transcriptText(target), "Transcript copied");
    else if (action === "download-docx") void exportRecording("docx", target);
    else if (action === "copy-summary")
      void copyText(target.summary?.text || "", "Summary copied");
    else if (action === "favorite")
      void patchRecording(target, { favorite: !target.favorite });
    else if (action === "export-audio") void exportRecording("wav", target);
    else if (action === "delete")
      void patchRecording(target, { deleted: !target.deleted });
  }
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const runMenuActionRef = useRef(runMenuAction);
  runMenuActionRef.current = runMenuAction;
  // Desktop: native menu, whose choice comes back as an event. Browser: an in-page menu.
  const openMenu = useCallback((target: Recording, x: number, y: number) => {
    if (api.showMenu) void api.showMenu(target.id);
    else setMenu({ recording: target, x, y });
  }, []);
  useEffect(
    () =>
      api.onMenuAction?.(({ id, action }) => {
        const target = itemsRef.current.find((r) => r.id === id);
        if (target) runMenuActionRef.current(target, action);
      }),
    [],
  );
  const currentAgent = settings?.agents?.find((a) => a.id === settings.agent);
  const speakers = useMemo(
    () =>
      active
        ? Object.keys(active.speakers).filter(
            (s) => !["overlap", "unknown"].includes(s),
          )
        : [],
    [active],
  );
  const visibleTurns = useMemo(
    () =>
      active?.turns.filter(
        (t) =>
          (speakerFilter === "all" || t.speaker === speakerFilter) &&
          `${t.text} ${active.speakers[t.speaker]}`
            .toLowerCase()
            .includes(transcriptSearch.toLowerCase()),
      ) || [],
    [active, speakerFilter, transcriptSearch],
  );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="window-space">
          <span className="app-name">
            <AudioLines size={17} /> Voices
          </span>
          <UnitedLink
            to="home"
            arrow={false}
            className="app-maker"
            title="Made by United Consulting Asia"
          >
            <UnitedMark />
          </UnitedLink>
        </div>
        <div className="sidebar-content">
          <div className="library-label">YOUR LIBRARY</div>
          <nav aria-label="Recording folders">
            {[
              { id: "all", icon: AudioLines, label: "All recordings" },
              { id: "favorites", icon: Star, label: "Favorites" },
              { id: "trash", icon: Trash2, label: "Recently deleted" },
            ].map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                className={`nav-item ${folder === id ? "selected" : ""}`}
                onClick={() => {
                  setFolder(id);
                  setShowDemo(false);
                }}
              >
                <Icon size={17} />
                <span>{label}</span>
                {id !== "trash" && (
                  <small>
                    {
                      items.filter(
                        (r) => !r.deleted && (id !== "favorites" || r.favorite),
                      ).length
                    }
                  </small>
                )}
              </button>
            ))}
          </nav>
          <div className="list-heading">
            <span>
              {folder === "all"
                ? "Recordings"
                : folder === "favorites"
                  ? "Favorites"
                  : "Recently deleted"}
            </span>
            <button
              className="icon-button"
              aria-label="Import audio"
              title="Import audio"
              disabled={saving || capture !== "idle"}
              onClick={() => fileRef.current?.click()}
            >
              <Plus size={17} />
            </button>
          </div>
          <label className="search">
            <Search size={14} />
            <input
              aria-label="Search recordings"
              placeholder="Search recordings"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <span>⌕</span>
          </label>
          <div className="recording-list">
            <RecordingList
              recordings={filtered}
              activeId={active?.id}
              onChoose={choose}
              onMenu={openMenu}
            />
            {!filtered.length && (
              <div className="library-empty">
                {query
                  ? "No matching recordings"
                  : folder === "trash"
                    ? "Nothing in recently deleted"
                    : folder === "favorites"
                      ? "Your favorite recordings will appear here."
                      : "Your conversations, all in one place."}
              </div>
            )}
          </div>
        </div>
        <UnitedLink to="ai" className="united-more">
          More AI tools &amp; consulting
        </UnitedLink>
        <div className="sidebar-footer">
          <button onClick={openSettings} className="settings-button">
            <Settings2 size={16} />
            <span>Settings</span>
          </button>
          <span className="local-label">
            <span />
            {HOSTED
              ? "On your server"
              : window.voices
                ? `On ${PLACE}`
                : "In this browser"}
          </span>
        </div>
      </aside>
      <main className="workspace">
        <header className="toolbar">
          <div className="breadcrumb">
            <Folder size={15} />
            <span>
              {showDemo
                ? "A look inside Voices"
                : folder === "favorites"
                  ? "Favorites"
                  : folder === "trash"
                    ? "Recently deleted"
                    : "All recordings"}
            </span>
          </div>
          <div className="toolbar-actions">
            <button
              className="text-button"
              onClick={() => fileRef.current?.click()}
              disabled={saving || capture !== "idle"}
            >
              <Upload size={15} /> Import audio
            </button>
            <span className="toolbar-divider" />
            {(api.joinCall || HOSTED) && (
              <button
                className="text-button"
                onClick={() => (HOSTED ? setGuide("Call") : setCallOpen(true))}
                disabled={saving || capture !== "idle" || !!busy}
              >
                <Video size={15} /> Record a call
              </button>
            )}
            <button
              className="record-top"
              onClick={record}
              disabled={capture !== "idle" || saving}
            >
              <span /> New recording
            </button>
          </div>
        </header>
        {error && (
          <div className="error-banner" role="alert">
            <span>{readableError(error)}</span>
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}
        {late.late && (
          <div className="setup-banner failed" role="alert">
            <span>
              {late.signedOut
                ? "You were signed out. "
                : "The connection to the server is down. "}
              Keep this tab open: your recording goes on here and is sent as soon
              as it can be.
            </span>
          </div>
        )}
        {capture !== "idle" && mixStopped && (
          <div className="setup-banner failed" role="alert">
            <span>
              {window.voices ? "Voices" : "The browser"} paused the sound
              processing, so nothing is being recorded right now.
            </span>
            <button
              className="text-button"
              onClick={() =>
                void mixerRef.current
                  ?.resume()
                  .then(() => setMixStopped(false))
                  .catch(() => {})
              }
            >
              Continue
            </button>
          </div>
        )}
        {capture !== "idle" && shareLost && (
          <div className="setup-banner failed" role="alert">
            <span>
              This computer’s sound isn’t being recorded, only your microphone.
            </span>
            <button
              className="text-button"
              onClick={() =>
                void shareAgain.current?.().catch((e) =>
                  setError(
                    `This computer’s sound still isn’t recorded: ${e instanceof Error ? e.message : e}`,
                  ),
                )
              }
            >
              Share it
            </button>
          </div>
        )}
        {capture === "idle" &&
          unfinished.map((u) => (
            <div className="setup-banner" role="status" key={u.id}>
              <span>
                A recording from{" "}
                {new Date(u.startedAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}{" "}
                was interrupted after about{" "}
                {Math.max(1, Math.round((u.heardAt - u.startedAt) / 60000))} min.
              </span>
              <button className="text-button" onClick={() => keepUnfinished(u, true)}>
                Save it
              </button>
              <button className="text-button" onClick={() => keepUnfinished(u, false)}>
                Discard
              </button>
            </div>
          ))}
        <SpeechBanner
          speech={speech}
          onRetry={installSpeech}
          onCancel={() => void api.cancelSpeechInstall?.()}
        />
        {capture !== "idle" ? (
          <section className="capture-view">
            <div className="eyebrow">
              {capture === "paused"
                ? "RECORDING PAUSED"
                : `LISTENING TO ${listening?.heard || "YOUR MICROPHONE"}`}
            </div>
            <h1>Stay in the conversation.</h1>
            <p>We’ll keep the words for you.</p>
            <div className="capture-time">
              {clock(elapsed)}
              <span
                className={
                  capture === "recording" ? "pulsing-dot" : "plain-dot"
                }
              />
            </div>
            <Waveform
              peaks={livePeaks}
              turns={[]}
              duration={elapsed}
              current={elapsed}
              live
            />
            <div className="capture-controls">
              <button className="secondary-button" onClick={pauseRecording}>
                {capture === "paused" ? (
                  <Play size={16} />
                ) : (
                  <Pause size={16} />
                )}{" "}
                {capture === "paused" ? "Resume" : "Pause"}
              </button>
              <button
                className="primary-button"
                onClick={() => media.current?.stop()}
              >
                <Square size={13} fill="currentColor" />{" "}
                {listening?.notetaker ? "Leave & save" : "Stop & save"}
              </button>
            </div>
            <div className="privacy-note">
              <ShieldCheck size={14} />{" "}
              {HOSTED
                ? "Sent to your Voices server as you speak, so a closed tab loses only the last moments."
                : `Audio stays ${window.voices ? `on ${PLACE}` : "in this browser"}. Transcribe when you’re ready.`}
            </div>
          </section>
        ) : saving ? (
          <section className="empty-state">
            <LoaderCircle className="spin" size={30} />
            <h2>Saving your recording…</h2>
            <p>Preparing your audio for playback and transcription.</p>
          </section>
        ) : !active ? (
          <section className="empty-state">
            <div className="empty-wave">
              <AudioLines size={62} strokeWidth={1} />
            </div>
            <div className="eyebrow">A LITTLE ROOM FOR EVERY VOICE</div>
            <h1>
              Good conversations.
              <br />
              Every word, remembered.
            </h1>
            <p>
              A familiar voice recorder, with a new way to listen.
              <br />
              Record a moment. Find the words. Follow every speaker.
            </p>
            <button
              className="large-record"
              onClick={record}
            >
              <span /> Start a recording
            </button>
            <button className="demo-button" onClick={() => setShowDemo(true)}>
              Explore a sample transcript <ArrowUpRight size={14} />
            </button>
            <div className="empty-benefits">
              <span>
                <Mic size={15} /> Effortless recording
              </span>
              <span>
                <Users size={15} /> Distinct speakers
              </span>
              <span>
                <ShieldCheck size={15} />{" "}
                {HOSTED ? "On your own server" : "Locally processed"}
              </span>
            </div>
          </section>
        ) : (
          <>
            <section className="recording-header">
              <div className="recording-kicker">
                {active.demo
                  ? "SAMPLE TRANSCRIPT · ILLUSTRATIVE CONTENT"
                  : new Date(active.createdAt)
                      .toLocaleDateString(undefined, {
                        weekday: "long",
                        month: "long",
                        day: "numeric",
                        year: "numeric",
                      })
                      .toUpperCase()}
              </div>
              <div className="title-row">
                {renaming ? (
                  <input
                    className="title-input"
                    aria-label="Recording title"
                    autoFocus
                    defaultValue={active.title}
                    onBlur={(e) => {
                      void patch({
                        title: e.target.value.trim() || active.title,
                      });
                      setRenaming(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") setRenaming(false);
                    }}
                  />
                ) : (
                  <h1>
                    <button
                      disabled={active.demo}
                      title="Rename recording"
                      onClick={() => setRenaming(true)}
                    >
                      {active.title}
                    </button>
                  </h1>
                )}
                <div className="title-actions">
                  <button
                    className={`icon-button ${active.favorite ? "favorited" : ""}`}
                    aria-label={
                      active.favorite
                        ? "Remove from favorites"
                        : "Add to favorites"
                    }
                    disabled={active.demo}
                    onClick={() => patch({ favorite: !active.favorite })}
                  >
                    <Star
                      size={18}
                      fill={active.favorite ? "currentColor" : "none"}
                    />
                  </button>
                  <div className="export-wrap">
                    <button
                      className="icon-button"
                      aria-label="Export recording"
                      disabled={active.demo}
                      onClick={() => setExportOpen(!exportOpen)}
                    >
                      <Download size={18} />
                    </button>
                    {exportOpen && (
                      <div className="export-menu">
                        {[
                          "wav",
                          ...(active.transcribed
                            ? ["docx", "txt", "json"]
                            : []),
                          ...(active.summary ? ["md"] : []),
                        ].map((kind) => (
                          <button
                            key={kind}
                            onClick={() => exportRecording(kind)}
                          >
                            {kind === "wav"
                              ? "Audio (.wav)"
                              : kind === "docx"
                                ? "Transcript (Word)"
                                : kind === "txt"
                                  ? "Transcript (.txt)"
                                  : kind === "json"
                                    ? "Transcript (.json)"
                                    : "Summary (.md)"}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    className="icon-button"
                    aria-label={
                      active.deleted ? "Restore recording" : "Delete recording"
                    }
                    disabled={active.demo || busy === active.id}
                    onClick={() => patch({ deleted: !active.deleted })}
                  >
                    {active.deleted ? (
                      <RotateCcw size={18} />
                    ) : (
                      <Trash2 size={17} />
                    )}
                  </button>
                  {active.deleted && api.remove && (
                    <button
                      className="text-button"
                      disabled={busy === active.id}
                      onClick={() => removeForever(active)}
                    >
                      Delete forever
                    </button>
                  )}
                </div>
              </div>
              <div className="recording-details">
                <span>
                  <Headphones size={14} />
                  {clock(active.duration)}
                </span>
                <i />
                {active.transcribed ? (
                  <span>
                    <Users size={14} />
                    {speakers.length} speakers
                  </span>
                ) : (
                  <span>Ready to transcribe</span>
                )}
                {active.language && (
                  <>
                    <i />
                    <span>
                      {languageName(active.language)}
                      {active.languageDetected ? " · detected" : ""}
                    </span>
                  </>
                )}
                <i />
                <span>
                  {active.demo
                    ? "Preview only · no audio"
                    : `Saved ${PLACE === "this browser" ? "in" : "on"} ${PLACE}`}
                </span>
              </div>
            </section>
            <section className="player">
              <Waveform
                peaks={active.peaks}
                turns={active.turns}
                duration={active.duration}
                current={current}
                onSeek={seek}
              />
              <div className="timeline-labels">
                {[0, 0.25, 0.5, 0.75, 1].map((n) => (
                  <span key={n}>{clock(n * active.duration)}</span>
                ))}
              </div>
              <div className="playback-controls">
                <div className="playback-time">
                  {clock(current)} <span>/ {clock(active.duration)}</span>
                </div>
                <div className="transport">
                  <button
                    className="icon-button skip"
                    aria-label="Back 15 seconds"
                    onClick={() => seek(Math.max(0, current - 15))}
                    disabled={active.demo}
                  >
                    <RotateCcw size={25} />
                    <span>15</span>
                  </button>
                  <button
                    className="play-button"
                    aria-label={playing ? "Pause playback" : "Play recording"}
                    onClick={togglePlayback}
                    disabled={active.demo}
                  >
                    {playing ? (
                      <Pause size={23} fill="currentColor" />
                    ) : (
                      <Play size={23} fill="currentColor" />
                    )}
                  </button>
                  <button
                    className="icon-button skip"
                    aria-label="Forward 15 seconds"
                    onClick={() =>
                      seek(Math.min(active.duration, current + 15))
                    }
                    disabled={active.demo}
                  >
                    <RotateCw size={25} />
                    <span>15</span>
                  </button>
                </div>
                <button
                  className="speed-button"
                  aria-label="Playback speed"
                  disabled={active.demo}
                  onClick={() => {
                    const next = speed === 2 ? 0.75 : speed + 0.25;
                    setSpeed(next);
                    if (audioRef.current) audioRef.current.playbackRate = next;
                  }}
                >
                  {speed}×
                </button>
              </div>
            </section>
            <section className="transcript-section">
              <div className="transcript-toolbar">
                <div className="tabs">
                  <button
                    className={tab === "transcript" ? "active" : ""}
                    onClick={() => setTab("transcript")}
                  >
                    <FileText size={15} />
                    Transcript
                  </button>
                  <button
                    className={tab === "speakers" ? "active" : ""}
                    onClick={() => setTab("speakers")}
                  >
                    <Users size={15} />
                    Speakers{" "}
                    {speakers.length > 0 && <small>{speakers.length}</small>}
                  </button>
                  <button
                    className={tab === "summary" ? "active" : ""}
                    onClick={() => setTab("summary")}
                  >
                    <Sparkles size={15} />
                    Summary
                  </button>
                </div>
                {active.transcribed && active.turns.length > 0 && (
                  <div className="transcript-actions">
                    <button
                      className="icon-button"
                      aria-label="Copy transcript"
                      title="Copy transcript"
                      onClick={() =>
                        copyText(transcriptText(active), "Transcript copied")
                      }
                    >
                      <Copy size={16} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label="Download transcript as Word"
                      title="Download as Word"
                      disabled={active.demo}
                      onClick={() => exportRecording("docx")}
                    >
                      <FileDown size={16} />
                    </button>
                  </div>
                )}
                {active.transcribed && (
                  <label className="transcript-search">
                    <Search size={15} />
                    <input
                      aria-label="Find in transcript"
                      placeholder="Find in transcript"
                      value={transcriptSearch}
                      onChange={(e) => setTranscriptSearch(e.target.value)}
                    />
                  </label>
                )}
              </div>
              {busy === active.id ? (
                <TranscribingView
                  progress={progress.id === active.id ? progress : undefined}
                  current={current}
                  onSeek={seek}
                />
              ) : !active.transcribed ? (
                <div className="transcript-empty">
                  <div className="transcript-symbol">
                    <FileText size={27} strokeWidth={1.3} />
                  </div>
                  <h2>The words are already here.</h2>
                  <p>
                    Turn this recording into a transcript.{" "}
                    <br />
                    Each speaker gets a voice, a name, and a color.
                  </p>
                  <button
                    className="secondary-button"
                    onClick={
                      engineReady
                        ? transcribe
                        : api.installSpeech
                          ? installSpeech
                          : openSettings
                    }
                    disabled={!!busy || speech?.state === "installing"}
                  >
                    <AudioLines size={16} />
                    {engineReady
                      ? "Transcribe recording"
                      : speech?.state === "installing"
                        ? "Installing transcription…"
                        : api.installSpeech
                          ? "Install transcription"
                          : "Set up transcription"}
                  </button>
                  <small>
                    Powered by NVIDIA Nemotron · Up to 8 speakers
                    {!engineReady && api.installSpeech
                      ? " · A one-time 1.5 GB download"
                      : ""}
                  </small>
                </div>
              ) : tab === "summary" ? (
                <SummaryPanel
                  recording={active}
                  key={active.id}
                  running={
                    summarizing?.id === active.id ? summarizing.workflow : null
                  }
                  otherRunning={!!summarizing && summarizing.id !== active.id}
                  agent={currentAgent}
                  agents={settings?.agents || []}
                  onAgent={chooseAgent}
                  install={agentInstall}
                  onInstall={installAgent}
                  onCancelInstall={cancelAgentInstall}
                  languages={languages}
                  summaryLanguage={settings?.summaryLanguage || "en-US"}
                  onLanguage={chooseSummaryLanguage}
                  onWrite={writeNote}
                  me={person?.name}
                  onKnowledgeBusy={(busy) =>
                    setSummarizing(
                      busy ? { id: active.id, workflow: "knowledge" } : null,
                    )
                  }
                  onRecording={(next) =>
                    setItems((prev) =>
                      prev.map((r) => (r.id === next.id ? next : r)),
                    )
                  }
                  onNotice={setNotice}
                  onError={setError}
                  onCancel={() => void api.cancelSummary?.()}
                  onCopy={(text) => void copyText(text, "Copied")}
                />
              ) : tab === "speakers" ? (
                <SpeakersPanel
                  key={active.id}
                  recording={active}
                  agent={currentAgent}
                  refresh={settingsOpen}
                  onRename={(names) => void patch({ speakers: names })}
                  onRecording={(next) =>
                    setItems((prev) =>
                      prev.map((r) => (r.id === next.id ? next : r)),
                    )
                  }
                  onError={setError}
                  onNotice={setNotice}
                />
              ) : (
                <>
                  <div className="speaker-filter">
                    <button
                      className={speakerFilter === "all" ? "active" : ""}
                      onClick={() => setSpeakerFilter("all")}
                    >
                      All speakers
                    </button>
                    {speakers.map((s) => (
                      <button
                        key={s}
                        className={speakerFilter === s ? "active" : ""}
                        onClick={() => setSpeakerFilter(s)}
                      >
                        <span style={{ background: speakerColor(s) }} />
                        {active.speakers[s]}
                      </button>
                    ))}
                    <span className="filter-hint">
                      {active.demo
                        ? "Sample content"
                        : "Click a passage to seek"}
                    </span>
                  </div>
                  <div className="transcript-content">
                    {visibleTurns.length ? (
                      visibleTurns.map((t, i) => (
                        <TranscriptTurn
                          key={`${t.start}-${i}`}
                          turn={t}
                          name={active.speakers[t.speaker]}
                          isCurrent={current >= t.start && current < t.end}
                          onSeek={seek}
                        />
                      ))
                    ) : (
                      <div className="no-results">
                        {transcriptSearch || speakerFilter !== "all"
                          ? "No matching passages."
                          : "No speech was detected in this recording."}
                      </div>
                    )}
                    <div className="transcript-end">
                      <span />{" "}
                      {active.demo
                        ? "End of sample transcript"
                        : "End of transcript"}{" "}
                      <span />
                    </div>
                  </div>
                </>
              )}
            </section>
            <footer className="workspace-footer">
              <span>
                <ShieldCheck size={13} />{" "}
                {active.demo
                  ? "Illustrative transcript · explore without recording"
                  : HOSTED
                    ? "Your audio stays on your Voices server"
                    : "Your audio stays on this device"}
              </span>
              {active.demo ? (
                <button onClick={() => setShowDemo(false)}>
                  Close sample <X size={13} />
                </button>
              ) : active.transcribed ? (
                <button onClick={transcribe} disabled={!!busy}>
                  Transcribe again
                </button>
              ) : (
                <span>Voices</span>
              )}
            </footer>
          </>
        )}
      </main>
      <input
        ref={fileRef}
        type="file"
        accept="audio/*,video/*,.m4a,.wav,.mp3,.aac,.flac,.ogg,.opus,.wma,.webm,.mp4,.mov,.mkv"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void importFile(file);
          }
          e.target.value = "";
        }}
      />
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
      {menu && (
        <RecordingMenu
          {...menu}
          onAction={(action) => runMenuAction(menu.recording, action)}
          onClose={() => setMenu(null)}
        />
      )}
      {notice && (
        <div className="toast" role="status">
          <Check size={15} />
          {notice}
        </div>
      )}
      {guide && (
        <CaptureGuide
          onClose={() => setGuide(null)}
          onShare={() => {
            setGuide(null);
            void startRecording("computer", guide);
          }}
          onMicrophone={() => {
            setGuide(null);
            void startRecording("microphone", guide);
          }}
        />
      )}
      {callOpen && (
        <div className="settings-overlay" onClick={() => setCallOpen(false)}>
          <form
            className="settings-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Record a call"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setCallOpen(false);
            }}
            onSubmit={(e) => {
              e.preventDefault();
              setCallOpen(false);
              void startRecording({ link: callLink });
              setCallLink("");
            }}
          >
            <div className="settings-heading">
              <h2>Record a call.</h2>
              <button
                type="button"
                className="icon-button"
                aria-label="Close"
                onClick={() => setCallOpen(false)}
              >
                <X size={19} />
              </button>
            </div>
            <div className="setting-field">
              <label>A call you are in on this computer</label>
              <p>
                Voices records what this computer plays (everyone else) and your
                microphone (you), in any call app. Nothing joins the call. Use
                headphones so the others are not picked up twice.
              </p>
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  setCallOpen(false);
                  void startRecording("computer", "Call");
                }}
              >
                Record this computer’s call
              </button>
            </div>
            <div className="setting-field">
              <label>Or send a notetaker to a call you are not in</label>
              <p>
                Voices opens the call in its own window, without your microphone
                or camera, and records what it hears. Join in that window
                yourself: call services turn away notetakers that join
                automatically.
              </p>
            </div>
            <div className="setting-field">
              <label htmlFor="call-link">Call link</label>
              <p>Google Meet, Zoom or Microsoft Teams.</p>
              <input
                id="call-link"
                className="call-link"
                autoFocus
                required
                placeholder="https://meet.google.com/abc-defg-hij"
                value={callLink}
                onChange={(e) => setCallLink(e.target.value)}
              />
            </div>
            <div className="setting-field">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={callSignIn}
                  onChange={(e) => setCallSignIn(e.target.checked)}
                />
                Sign in to the call service
              </label>
              <p>
                Off: the notetaker joins as a guest under a name you type, such
                as “Voices notetaker”, and nothing is kept afterwards. On: you
                can sign in inside that window (for calls that refuse guests)
                and stay signed in there for next time. Your password goes to
                the service, not to Voices.{" "}
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    void api
                      .forgetCallSignIns?.()
                      .then(() => setNotice("Signed out of call services"))
                  }
                >
                  Sign out everywhere
                </button>
              </p>
            </div>
            <div className="settings-note">
              <ShieldCheck size={18} />
              <p>
                Tell everyone the call is being recorded, and get their
                agreement where the law asks for it.
              </p>
            </div>
            <button
              className="secondary-button settings-done"
              disabled={!callLink.trim()}
            >
              Join and record
            </button>
          </form>
        </div>
      )}
      {settingsOpen && (
        <div
          className="settings-overlay"
          onClick={() => setSettingsOpen(false)}
        >
          <section
            className="settings-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Settings"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSettingsOpen(false);
            }}
          >
            <div className="settings-heading">
              <h2>Make yourself at home.</h2>
              <button
                className="icon-button"
                autoFocus
                aria-label="Close settings"
                onClick={() => setSettingsOpen(false)}
              >
                <X size={19} />
              </button>
            </div>
            <p className="settings-description">
              {HOSTED
                ? "Recordings are sent to your Voices server as they happen. They are kept and transcribed there, with NVIDIA’s speech engine, and no other company hears them."
                : "Recording works right away. Transcription runs on this device with NVIDIA’s speech engine and models, which Voices downloads once when you install transcription (about 1.5 GB)."}
            </p>
            <div className="engine-status" role="status">
              <span className={engineReady ? "ready-dot" : "plain-dot"} />
              {speechStatus(speech)}
              {api.installSpeech &&
                (speech?.state === "missing" || speech?.state === "failed") && (
                  <button className="text-button" onClick={installSpeech}>
                    {speech.state === "failed"
                      ? "Try again"
                      : "Install transcription"}
                  </button>
                )}
              {speech?.state === "installing" && (
                <button
                  className="text-button"
                  onClick={() => void api.cancelSpeechInstall?.()}
                >
                  Cancel
                </button>
              )}
            </div>
            <div className="setting-field">
              <label htmlFor="source-setting">New recordings hear</label>
              <p>
                {recordSource === "computer"
                  ? `Everything this computer plays, such as the other people in an online call in any app, plus your microphone. Use headphones so they aren’t recorded twice; other sounds the computer plays are recorded too.${window.voices ? "" : " Your browser asks which tab or screen to share each time: choose the one with the call and share its audio."}`
                  : "Only your microphone. People in an online call are recorded only if your microphone hears them from the speakers."}
                {!window.voices && support().reach === "none"
                  ? " This browser can’t share the computer’s sound. Use Chrome or Edge on a computer, or the Voices desktop app, to record online calls."
                  : !window.voices && support().reach === "tab"
                    ? " On this computer, the browser can share the sound of one tab; calls in the Zoom or Teams app need the Voices desktop app."
                    : ""}
              </p>
              <select
                id="source-setting"
                className="language-select"
                value={recordSource}
                disabled={
                  !api.setRecordSource ||
                  (!window.voices && support().reach === "none")
                }
                onChange={async (e) => {
                  const next = await api.setRecordSource?.(
                    e.target.value as RecordSource,
                  );
                  if (next) setSettings(next);
                }}
              >
                <option value="computer">
                  This computer and your microphone
                </option>
                <option value="microphone">Your microphone only</option>
              </select>
            </div>
            <div className="setting-field">
              <label htmlFor="language-setting">Spoken language</label>
              <p>
                Automatic listens to a minute of each recording to decide.
                Choose a language if it guesses wrong, then transcribe again.
              </p>
              <select
                id="language-setting"
                className="language-select"
                value={settings?.language || "auto"}
                disabled={!api.setLanguage}
                onChange={async (e) => {
                  const next = await api.setLanguage?.(e.target.value);
                  if (next) setSettings(next);
                }}
              >
                <option value="auto">Automatic (recommended)</option>
                {languages
                  .map((code) => [code, languageName(code)])
                  .sort((a, b) => a[1].localeCompare(b[1]))
                  .map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
              </select>
            </div>
            {api.setAgentServer && (
              <AgentServerSettings settings={settings} onSettings={setSettings} />
            )}
            <div className="setting-field">
              <label htmlFor="agent-setting">
                Agent for summaries and notes
              </label>
              <p>
                {HOSTED
                  ? `Voices hands the transcript text to an agent on the server${api.setAgent ? ", the same for everyone." : ", chosen by your administrator."}`
                  : "Voices hands the transcript text to an agent you already use."}
                {HOSTED
                  ? currentAgent && !currentAgent.path
                    ? ` ${currentAgent.name} isn’t installed there yet.`
                    : ""
                  : currentAgent
                  ? currentAgent.server
                    ? ` On ${currentAgent.server}: ${currentAgent.path || `${currentAgent.name} wasn’t found there.`}`
                    : ` ${currentAgent.path || `${currentAgent.name} was not found on this computer.`}`
                  : " Available in the desktop app."}
              </p>
              <select
                id="agent-setting"
                className="language-select"
                value={settings?.agent || ""}
                disabled={!api.setAgent}
                onChange={async (e) => {
                  const next = await api.setAgent?.(e.target.value);
                  if (next) setSettings(next);
                }}
              >
                {settings?.agents?.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                    {agent.path ? "" : " (not found)"}
                  </option>
                ))}
              </select>
              {currentAgent && <p>{currentAgent.limits}</p>}
              {currentAgent?.installable && !currentAgent.path ? (
                <InstallAgent
                  agent={currentAgent}
                  install={agentInstall}
                  onInstall={() => installAgent(currentAgent.id)}
                  onCancel={cancelAgentInstall}
                />
              ) : currentAgent?.server ? (
                <ServerAgentPath
                  key={`${currentAgent.id}-${currentAgent.server}`}
                  agent={currentAgent}
                  typed={settings?.serverAgentPaths?.[currentAgent.id]}
                  onSettings={setSettings}
                />
              ) : HOSTED ? null : (
                <button
                  className="secondary-button"
                  onClick={async () => {
                    const next = await api.setAgent?.(settings!.agent!, true);
                    if (next) setSettings(next);
                  }}
                  disabled={!api.setAgent || !settings?.agent}
                >
                  Choose program <ChevronDown size={13} />
                </button>
              )}
            </div>
            <ConnectionsSettings />
            {person && <AccountSettings person={person} />}
            {person?.admin && <PeopleSettings person={person} />}
            <div className="settings-note">
              <ShieldCheck size={18} />
              <p>
                Audio is processed on {HOSTED ? "your Voices server" : "this device"}.
                Speaker names are assigned by you.
              </p>
            </div>
            <MadeByUnited />
            {!window.voices && !HOSTED && (
              <p className="subtle-note">
                You’re in the browser preview. Open the Electron app to use
                local transcription.
              </p>
            )}
            <button
              className="primary-button settings-done"
              onClick={() => setSettingsOpen(false)}
            >
              Done
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
