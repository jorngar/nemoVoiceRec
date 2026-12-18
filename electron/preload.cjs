const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("voices", {
  list: () => ipcRenderer.invoke("recordings:list"),
  save: (item, audio) => ipcRenderer.invoke("recordings:save", item, audio),
  update: (id, changes) => ipcRenderer.invoke("recordings:update", id, changes),
  audio: (id) => ipcRenderer.invoke("recordings:audio", id),
  audioUrl: (id) => `voices-audio://recording/${encodeURIComponent(id)}`,
  importFile: (file, title) => {
    const filePath = webUtils.getPathForFile(file);
    return filePath
      ? ipcRenderer.invoke("recordings:import", filePath, title)
      : Promise.resolve(null);
  },
  joinCall: (link, signIn) => ipcRenderer.invoke("call:join", link, signIn),
  listenToCall: () => ipcRenderer.invoke("call:listen"),
  forgetCallSignIns: () => ipcRenderer.invoke("call:forget"),
  callAudio: (id, bytes) => ipcRenderer.invoke("call:audio", id, bytes),
  finishCall: (id, title, discard) =>
    ipcRenderer.invoke("call:finish", id, title, discard),
  onCallClosed: (fn) => {
    const handler = (_event, id) => fn(id);
    ipcRenderer.on("call:closed", handler);
    return () => ipcRenderer.removeListener("call:closed", handler);
  },
  export: (id, kind, data) =>
    ipcRenderer.invoke("recordings:export", id, kind, data),
  showMenu: (id) => ipcRenderer.invoke("recordings:menu", id),
  onMenuAction: (fn) => {
    const handler = (_event, choice) => fn(choice);
    ipcRenderer.on("recordings:menu-action", handler);
    return () => ipcRenderer.removeListener("recordings:menu-action", handler);
  },
  settings: () => ipcRenderer.invoke("settings:get"),
  setLanguage: (language) => ipcRenderer.invoke("settings:language", language),
  languages: () => ipcRenderer.invoke("settings:languages"),
  setSummaryLanguage: (language) =>
    ipcRenderer.invoke("settings:summaryLanguage", language),
  setAgent: (agent, choose) =>
    ipcRenderer.invoke("settings:agent", agent, choose),
  setAgentServer: (runsOn, server) =>
    ipcRenderer.invoke("settings:agentServer", runsOn, server),
  chooseServerKey: (clear) => ipcRenderer.invoke("settings:agentServerKey", clear),
  checkAgentServer: () => ipcRenderer.invoke("agents:checkServer"),
  installAgent: (id) => ipcRenderer.invoke("agents:install", id),
  cancelAgentInstall: () => ipcRenderer.invoke("agents:cancelInstall"),
  onAgentInstall: (fn) => {
    const handler = (_event, state) => fn(state);
    ipcRenderer.on("agents:install", handler);
    return () => ipcRenderer.removeListener("agents:install", handler);
  },
  createServerKey: () => ipcRenderer.invoke("agents:createKey"),
  setupServerWithPassword: (input) =>
    ipcRenderer.invoke("agents:passwordSetup", input),
  setServerAgentPath: (id, value) =>
    ipcRenderer.invoke("settings:serverAgentPath", id, value),
  setRecordSource: (source) =>
    ipcRenderer.invoke("settings:recordSource", source),
  connections: () => ipcRenderer.invoke("connections:list"),
  saveConnection: (input) => ipcRenderer.invoke("connections:save", input),
  removeConnection: (id) => ipcRenderer.invoke("connections:remove", id),
  testConnection: (id) => ipcRenderer.invoke("connections:test", id),
  summarize: (id, workflow, question) =>
    ipcRenderer.invoke("summary:create", id, workflow, question),
  cancelSummary: () => ipcRenderer.invoke("summary:cancel"),
  knowledgePlan: (id, context) =>
    ipcRenderer.invoke("knowledge:plan", id, context),
  vaults: () => ipcRenderer.invoke("vault:known"),
  useVault: (where) => ipcRenderer.invoke("vault:use", where),
  chooseVault: () => ipcRenderer.invoke("vault:choose"),
  vaultList: () => ipcRenderer.invoke("vault:list"),
  vaultRead: (relative) => ipcRenderer.invoke("vault:read", relative),
  vaultWrite: (relative, text, expected) =>
    ipcRenderer.invoke("vault:write", relative, text, expected),
  vaultOpen: (relative) => ipcRenderer.invoke("vault:open", relative),
  inferSpeakers: (id) => ipcRenderer.invoke("speakers:infer", id),
  odooFind: (connectionId, names) =>
    ipcRenderer.invoke("odoo:find", connectionId, names),
  odooApply: (connectionId, recordingId, steps) =>
    ipcRenderer.invoke("odoo:apply", connectionId, recordingId, steps),
  odooOpen: (connectionId, contactId) =>
    ipcRenderer.invoke("odoo:open", connectionId, contactId),
  status: () => ipcRenderer.invoke("engine:status"),
  speechState: () => ipcRenderer.invoke("speech:state"),
  installSpeech: () => ipcRenderer.invoke("speech:install"),
  cancelSpeechInstall: () => ipcRenderer.invoke("speech:cancel"),
  onSpeechState: (fn) => {
    const handler = (_event, state) => fn(state);
    ipcRenderer.on("speech:state", handler);
    return () => ipcRenderer.removeListener("speech:state", handler);
  },
  transcribe: (id) => ipcRenderer.invoke("engine:transcribe", id),
  cancel: () => ipcRenderer.invoke("engine:cancel"),
  recording: (value) => ipcRenderer.invoke("recording:state", value),
  microphone: () => ipcRenderer.invoke("microphone:request"),
  onProgress: (fn) => {
    const handler = (_event, message) => fn(message);
    ipcRenderer.on("engine:progress", handler);
    return () => ipcRenderer.removeListener("engine:progress", handler);
  },
});
