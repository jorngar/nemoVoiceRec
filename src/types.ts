export type Turn = {
  start: number;
  end: number;
  speaker: string;
  text: string;
};
export type Recording = {
  id: string;
  title: string;
  createdAt: string;
  duration: number;
  peaks: number[];
  favorite: boolean;
  deleted: boolean;
  turns: Turn[];
  speakers: Record<string, string>;
  activity?: Omit<Turn, "text">[];
  transcribed?: boolean;
  language?: string;
  languageDetected?: boolean;
  summary?: Summary;
  notes?: Partial<Record<Exclude<Workflow, "summary">, Summary>>;
  // Which Odoo contact each voice is, from the last sync with that connection.
  odoo?: {
    connection: string;
    contacts: Record<string, { id: number; name: string; noted?: string }>;
  };
  demo?: boolean;
  // When it was last added to the Obsidian knowledge base, and where its page went.
  knowledge?: { addedAt: string; vault: string; meeting: string; pages: number };
};
export type Progress = {
  id?: string;
  message: string;
  done?: number;
  total?: number;
  turns?: Turn[];
  started?: number;
};
// What the agent can write about a recording. The summary is stored in `summary`,
// the others in `notes`.
export type Workflow = "summary" | "minutes" | "actions" | "email" | "ask";
// "Add to knowledge base": what the window sends the agent from the vault, and what the agent
// proposes (see electron/knowledge.cjs and src/knowledge.ts).
export type KnowledgeContext = {
  vault: string;
  pages: {
    id: string;
    title: string;
    kind: "entity" | "source" | "overview" | "other";
    text: string;
  }[];
  catalog: string[];
  me?: string;
};
export type KnowledgeEntity = {
  name: string;
  type: "person" | "organization" | "project" | "product" | "place" | "other";
  page: string | null;
  speaker: string | null;
  role: string | null;
  facts: string[];
  related: string[];
};
export type KnowledgePlan = {
  title: string;
  description: string;
  tags: string[];
  body: string;
  entities: KnowledgeEntity[];
  agent?: string;
};
// An Obsidian vault on this computer (the desktop app).
export type VaultInfo = { path: string; name: string; open?: boolean };
export type Summary = {
  text: string;
  language: string;
  createdAt: string;
  speakers: Record<string, string>;
  agent?: string;
  question?: string;
};
export type Agent = {
  id: string;
  name: string;
  path: string | null;
  limits: string;
  // Set when agents run on a server: who@where, as shown to the user.
  server?: string;
  // Voices can install it itself (Kilo Code).
  installable?: boolean;
};
// Voices installing an agent (Kilo Code).
export type AgentInstall = {
  id: string;
  state: "idle" | "installing" | "installed" | "failed";
  done?: number;
  total?: number;
  verifying?: boolean;
  version?: string;
  error?: string;
};
// A server reached over SSH where agents run. The key itself never leaves ~/.ssh.
export type AgentServer = {
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
};
// A name the agent found in the conversation for one voice, with the line that shows it.
export type NameSuggestion = {
  speaker: string;
  name: string;
  confidence: "high" | "medium" | "low";
  evidence: string;
};
export type OdooContact = {
  id: number;
  name: string;
  email: string;
  phone: string;
  job: string;
  company: string;
  same?: boolean;
};
// What to do in Odoo for one voice: link an existing contact or create one, and log a note.
export type OdooStep = {
  speaker: string;
  contact?: number;
  contactName?: string;
  create?: string;
  note: string;
};
export type OdooResult = {
  speaker: string;
  ok: boolean;
  id?: number;
  created?: boolean;
  noted?: boolean;
  error?: string;
};
export type MenuAction =
  | "copy-transcript"
  | "download-docx"
  | "copy-summary"
  | "favorite"
  | "export-audio"
  | "delete";
// What a new recording hears: this computer's sound (people in an online call) and the
// microphone, or the microphone alone.
export type RecordSource = "computer" | "microphone";
// Transcription, installed on request: the engine and models (about 1.5 GB).
export type SpeechSetup =
  | { state: "checking" | "missing" | "installed" }
  | {
      state: "installing";
      step: number;
      steps: number;
      name: string;
      done: number;
      total: number;
      verifying?: boolean;
    }
  | { state: "failed"; error: string };
export type Settings = {
  enginePath: string;
  modelPath: string;
  language?: string;
  summaryLanguage?: string;
  agent?: string;
  agents?: Agent[];
  recordSource?: RecordSource;
  agentRunsOn?: "computer" | "server";
  agentServer?: AgentServer;
  serverAgentPaths?: Record<string, string>;
  serverFound?: Record<string, string | null> | null;
  serverSystem?: string | null;
  serverCheckedAt?: string | null;
  sshAvailable?: boolean;
  // Voices' own SSH key, once made: where it is and its public half (never the private one).
  voicesKey?: { path: string; publicKey: string } | null;
};
// A tool Voices is connected to. The key itself stays in the main process; the window only
// learns whether one is saved.
export type ConnectionKind = "odoo" | "strapi" | "other";
export type Connection = {
  id: string;
  kind: ConnectionKind;
  name: string;
  url: string;
  database?: string;
  username?: string;
  header?: string;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
};
export type ConnectionInput = Partial<
  Pick<Connection, "id" | "database" | "username" | "header">
> &
  Pick<Connection, "kind" | "name" | "url"> & { secret?: string };
// The web version's recording on its way to the server: `late` while pieces wait for the
// connection (or for signing in again).
export type StreamState = { late: boolean; signedOut?: boolean };
// A recording that stopped arriving without being finished.
export type Unfinished = {
  id: string;
  startedAt: number;
  heardAt: number;
  bytes: number;
};
export interface Bridge {
  list(): Promise<Recording[]>;
  save(item: Recording, audio: ArrayBuffer | Blob): Promise<Recording>;
  update(id: string, changes: Partial<Recording>): Promise<Recording>;
  audio(id: string): Promise<Uint8Array | Blob>;
  audioUrl?(id: string): string;
  importFile?(file: File, title: string): Promise<Recording | null>;
  joinCall?(
    link: string,
    signIn: boolean,
  ): Promise<{ id: string; service: string }>;
  listenToCall?(): Promise<{ id: string; service: string; computer?: boolean }>;
  forgetCallSignIns?(): Promise<void>;
  callAudio?(id: string, bytes: ArrayBuffer): Promise<void>;
  finishCall?(
    id: string,
    title: string,
    discard?: boolean,
  ): Promise<Recording | null>;
  onCallClosed?(fn: (id: string) => void): () => void;
  onStreamState?(fn: (state: StreamState) => void): () => void;
  unfinished?(): Promise<Unfinished[]>;
  remove?(id: string): Promise<void>;
  transcribing?(): Promise<string | null>;
  export(
    id: string,
    kind: string,
    data?: string | Uint8Array,
  ): Promise<boolean>;
  showMenu?(id: string): Promise<void>;
  onMenuAction?(
    fn: (choice: { id: string; action: MenuAction }) => void,
  ): () => void;
  settings(): Promise<Settings>;
  setLanguage?(language: string): Promise<Settings>;
  languages?(): Promise<string[]>;
  setSummaryLanguage?(language: string): Promise<Settings>;
  setAgent?(agent: string, choose?: boolean): Promise<Settings | null>;
  setAgentServer?(
    runsOn: "computer" | "server",
    server?: { host: string; port?: string },
  ): Promise<Settings>;
  chooseServerKey?(clear?: boolean): Promise<Settings | null>;
  checkAgentServer?(): Promise<Settings>;
  setServerAgentPath?(id: string, value: string): Promise<Settings>;
  createServerKey?(): Promise<Settings>;
  installAgent?(id: string): Promise<Settings>;
  cancelAgentInstall?(): Promise<void>;
  onAgentInstall?(fn: (state: AgentInstall) => void): () => void;
  setupServerWithPassword?(input: {
    host: string;
    user: string;
    port?: string;
    password: string;
  }): Promise<Settings>;
  setRecordSource?(source: RecordSource): Promise<Settings>;
  connections?(): Promise<Connection[]>;
  saveConnection?(input: ConnectionInput): Promise<Connection[]>;
  removeConnection?(id: string): Promise<Connection[]>;
  testConnection?(id: string): Promise<{ ok: boolean; message: string }>;
  summarize?(
    id: string,
    workflow: Workflow,
    question?: string,
  ): Promise<Recording>;
  cancelSummary?(): Promise<void>;
  inferSpeakers?(id: string): Promise<NameSuggestion[]>;
  knowledgePlan?(id: string, context: KnowledgeContext): Promise<KnowledgePlan>;
  // The desktop app's vault; the web version uses the browser's folder access instead.
  vaults?(): Promise<{ current: VaultInfo | null; found: VaultInfo[] }>;
  useVault?(path: string | null): Promise<VaultInfo | null>;
  chooseVault?(): Promise<VaultInfo | null>;
  vaultList?(): Promise<string[]>;
  vaultRead?(path: string): Promise<string>;
  vaultWrite?(path: string, text: string, expected: string | null): Promise<void>;
  vaultOpen?(path: string): Promise<void>;
  odooFind?(connectionId: string, names: string[]): Promise<OdooContact[][]>;
  odooApply?(
    connectionId: string,
    recordingId: string,
    steps: OdooStep[],
  ): Promise<{ recording: Recording; results: OdooResult[] }>;
  odooOpen?(connectionId: string, contactId: number): Promise<void>;
  status(): Promise<{ ready: boolean; speech?: SpeechSetup }>;
  speechState?(): Promise<SpeechSetup>;
  installSpeech?(): Promise<SpeechSetup>;
  cancelSpeechInstall?(): Promise<void>;
  onSpeechState?(fn: (state: SpeechSetup) => void): () => void;
  transcribe(id: string): Promise<Recording>;
  cancel(): Promise<void>;
  recording(value: boolean): Promise<void>;
  microphone(): Promise<boolean>;
  onProgress(fn: (update: Progress) => void): () => void;
}
declare global {
  interface Window {
    voices?: Bridge;
  }
}
