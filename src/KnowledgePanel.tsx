// "Add to knowledge base", in the Summary tab: connects the person's Obsidian vault, has their
// agent propose a meeting page and additions to the pages about the people and companies in
// the conversation, and writes what they approve (see knowledge.ts).
import React, { useEffect, useMemo, useState } from "react";
import { BookOpen, Check, ExternalLink, FolderOpen, LoaderCircle, Sparkles } from "lucide-react";
import type { Agent, Recording, VaultInfo } from "./types";
import { api } from "./storage";
import {
  addedLines,
  applyChanges,
  compose,
  detectLayout,
  indexVault,
  prepare,
  selectContext,
  type Choices,
  type Draft,
  type VaultFiles,
} from "./knowledge";
import {
  allowFolder,
  canPickFolders,
  desktopVault,
  folderVault,
  forgetFolder,
  obsidianLink,
  pickFolder,
  rememberedFolder,
  type Folder,
} from "./vault";

const readable = (error: unknown) =>
  String(error instanceof Error ? error.message : error).replace(
    /(Error invoking remote method '[^']+': )?(Error: )+/g,
    "",
  );
type Connection =
  | { state: "loading" }
  | { state: "none"; found: VaultInfo[] }
  | { state: "locked"; folder: Folder }
  | { state: "ready"; files: VaultFiles; where: string };
type Stage =
  | { step: "idle" }
  | { step: "reading" }
  | { step: "asking"; pages: number }
  | { step: "review"; draft: Draft; choices: Choices; files: VaultFiles }
  | { step: "writing" }
  | { step: "done"; meeting: string; count: number; vault: string };

export function KnowledgePanel({
  recording,
  agent,
  blocked,
  me,
  onBusy,
  onRecording,
  onNotice,
  onError,
}: {
  recording: Recording;
  agent?: Agent;
  blocked: boolean;
  me?: string;
  onBusy: (busy: boolean) => void;
  onRecording: (next: Recording) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const desktop = !!api.vaultList;
  const [connection, setConnection] = useState<Connection>({ state: "loading" });
  const [stage, setStage] = useState<Stage>({ step: "idle" });
  const [shown, setShown] = useState<string | null>(null);
  const name = agent?.name || "your agent";
  const busy = !["idle", "review", "done"].includes(stage.step);

  async function load() {
    if (desktop) {
      const { current, found } = await api.vaults!();
      setConnection(
        current
          ? { state: "ready", files: desktopVault(current.name), where: current.path }
          : { state: "none", found },
      );
      return;
    }
    const remembered = canPickFolders ? await rememberedFolder() : null;
    if (!remembered) setConnection({ state: "none", found: [] });
    else if (remembered.permission === "granted")
      setConnection({ state: "ready", files: folderVault(remembered.folder), where: "Folder on this computer" });
    else setConnection({ state: "locked", folder: remembered.folder });
  }
  useEffect(() => {
    load().catch((e) => {
      onError(readable(e));
      setConnection({ state: "none", found: [] });
    });
  }, []);

  async function connect(run: () => Promise<void>) {
    try {
      await run();
    } catch (e) {
      // Closing the browser's folder picker is not an error.
      if (!(e instanceof DOMException && e.name === "AbortError")) onError(readable(e));
    }
  }
  const useVault = (where: string) =>
    connect(async () => {
      const info = await api.useVault!(where);
      if (info) setConnection({ state: "ready", files: desktopVault(info.name), where: info.path });
    });
  const choose = () =>
    connect(async () => {
      if (desktop) {
        const info = await api.chooseVault!();
        if (info) setConnection({ state: "ready", files: desktopVault(info.name), where: info.path });
        return;
      }
      const folder = await pickFolder();
      setConnection({ state: "ready", files: folderVault(folder), where: "Folder on this computer" });
    });
  const unlock = (folder: Folder) =>
    connect(async () => {
      if (await allowFolder(folder))
        setConnection({ state: "ready", files: folderVault(folder), where: "Folder on this computer" });
    });
  const change = () =>
    connect(async () => {
      if (desktop) await api.useVault!(null);
      else await forgetFolder();
      setStage({ step: "idle" });
      await load();
    });
  const openPage = (vault: string, path: string) =>
    connect(async () => {
      if (desktop) await api.vaultOpen!(path);
      else window.location.href = obsidianLink(vault, path);
    });

  async function start() {
    if (connection.state !== "ready" || !api.knowledgePlan) return;
    const { files } = connection;
    onBusy(true);
    setStage({ step: "reading" });
    try {
      const paths = await files.list();
      const layout = detectLayout(paths);
      const pages = await indexVault(files, paths, layout);
      const { context, chosen, texts } = await selectContext(recording, pages, files, me);
      setStage({ step: "asking", pages: context.pages.length });
      const plan = await api.knowledgePlan(recording.id, context);
      const draft = await prepare(plan, recording, files, paths, layout, pages, chosen, texts);
      setShown(null);
      setStage({ step: "review", draft, choices: { transcript: true, skip: [] }, files });
    } catch (e) {
      onError(readable(e));
      setStage({ step: "idle" });
    } finally {
      onBusy(false);
    }
  }
  const changes = useMemo(
    () =>
      stage.step === "review"
        ? compose(stage.draft, recording, stage.choices, stage.draft.plan.agent)
        : [],
    [stage, recording],
  );
  async function add() {
    if (stage.step !== "review") return;
    const { draft, files } = stage;
    onBusy(true);
    setStage({ step: "writing" });
    try {
      await applyChanges(files, changes);
      try {
        onRecording(
          await api.update(recording.id, {
            knowledge: {
              addedAt: new Date().toISOString(),
              vault: files.name,
              meeting: draft.meetingPath,
              pages: changes.length,
            },
          }),
        );
      } catch {
        // The pages are written; only the note on the recording is missing.
      }
      setStage({ step: "done", meeting: draft.meetingPath, count: changes.length, vault: files.name });
      onNotice("Added to your knowledge base");
    } catch (e) {
      onError(readable(e));
      setStage(stage);
    } finally {
      onBusy(false);
    }
  }
  function toggle(key: string) {
    if (stage.step !== "review") return;
    const { choices } = stage;
    setStage({
      ...stage,
      choices:
        key === "transcript"
          ? { ...choices, transcript: !choices.transcript }
          : {
              ...choices,
              skip: choices.skip.includes(key)
                ? choices.skip.filter((k) => k !== key)
                : [...choices.skip, key],
            },
    });
  }

  const vaultLine =
    connection.state === "ready" ? (
      <div className="kb-vault">
        <BookOpen size={15} />
        <span>
          <b>{connection.files.name}</b>
          <small>{connection.where}</small>
        </span>
        <button className="text-button" disabled={busy} onClick={change}>
          Change
        </button>
      </div>
    ) : connection.state === "locked" ? (
      <div className="kb-vault">
        <BookOpen size={15} />
        <span>
          <b>{connection.folder.name}</b>
          <small>The browser needs your permission again for this folder.</small>
        </span>
        <button className="secondary-button" onClick={() => void unlock(connection.folder)}>
          Allow access
        </button>
        <button className="text-button" onClick={change}>
          Choose another
        </button>
      </div>
    ) : connection.state === "none" ? (
      <div className="kb-connect">
        {connection.found.map((v) => (
          <button key={v.path} className="kb-choice" onClick={() => void useVault(v.path)}>
            <BookOpen size={15} />
            <span>
              <b>Use “{v.name}”</b>
              <small>{v.path}</small>
            </span>
          </button>
        ))}
        {desktop || canPickFolders ? (
          <button className="secondary-button" onClick={choose}>
            <FolderOpen size={14} />
            {connection.found.length ? "Choose another folder…" : "Choose your vault’s folder…"}
          </button>
        ) : (
          <p className="subtle-note">
            Writing to an Obsidian vault from the browser needs Chrome or Edge on a computer.
          </p>
        )}
      </div>
    ) : null;

  return (
    <div className="kb">
      <p className="kb-intro">
        Voices reads your Obsidian vault {desktop ? "on this computer" : "in this browser"} and
        picks the pages about the people, companies and projects in this conversation. {name}{" "}
        gets those pages (at most 10) with the transcript, and proposes a meeting page and what
        to add to the others. You see every change before it is written; pages that exist are
        only added to.{" "}
        {!desktop &&
          "The vault stays on this computer: the browser writes the pages into its folder, and only the chosen pages go to your Voices server for the agent."}
      </p>
      {vaultLine}
      {connection.state === "ready" && stage.step === "idle" && (
        <div className="summary-controls">
          <button className="secondary-button" disabled={blocked} onClick={start}>
            <Sparkles size={15} />
            Add to knowledge base{agent ? ` with ${agent.name}` : ""}
          </button>
        </div>
      )}
      {recording.knowledge && (stage.step === "idle" || stage.step === "review") && (
        <p className="subtle-note kb-added">
          Added to {recording.knowledge.vault} on{" "}
          {new Date(recording.knowledge.addedAt).toLocaleDateString()}. Adding it again makes
          another meeting page.{" "}
          {connection.state === "ready" && connection.files.name === recording.knowledge.vault && (
            <button
              className="text-button"
              onClick={() => void openPage(recording.knowledge!.vault, recording.knowledge!.meeting)}
            >
              <ExternalLink size={12} /> Open in Obsidian
            </button>
          )}
        </p>
      )}
      {(stage.step === "reading" || stage.step === "asking" || stage.step === "writing") && (
        <div className="summary-running">
          <LoaderCircle className="spin" size={18} />
          {stage.step === "reading"
            ? "Reading your vault…"
            : stage.step === "writing"
              ? "Writing to your vault…"
              : `${name === "your agent" ? "Your agent" : name} is reading the transcript${stage.pages ? ` and ${stage.pages} ${stage.pages === 1 ? "page" : "pages"} from your vault` : ""}… long recordings can take a few minutes.`}
          {stage.step === "asking" && (
            <button className="text-button" onClick={() => void api.cancelSummary?.()}>
              Cancel
            </button>
          )}
        </div>
      )}
      {stage.step === "review" && (
        <div className="kb-review">
          <h3>
            Ready to add to {stage.files.name}
            <small>
              {changes.length} {changes.length === 1 ? "page" : "pages"}
            </small>
          </h3>
          <p className="kb-review-intro">
            Nothing is written until you choose Add to vault. Untick what you don’t want; links to
            an unticked page stay as plain links.
          </p>
          {[
            "meeting",
            "transcript",
            ...stage.draft.targets.map((t) => t.key),
            "index",
            "log",
          ].map((key) => {
            const made = changes.find((c) => c.key === key);
            const target = stage.draft.targets.find((t) => t.key === key);
            const optional = key === "transcript" || !!target;
            const on = key === "transcript" ? stage.choices.transcript : !stage.choices.skip.includes(key);
            const label = made?.label || target?.display || `${stage.draft.title} transcript`;
            const path = made?.path || target?.path || stage.draft.transcriptPath;
            const detail =
              made?.detail ||
              (target ? (target.exists ? "Existing page" : `New ${target.entity.type}`) : "Full transcript");
            return (
              <div className="kb-row" key={key}>
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!optional}
                    onChange={() => toggle(key)}
                  />
                  <span>
                    <b>
                      {label} {made && <em>{made.before === null ? "New page" : "Adds to page"}</em>}
                    </b>
                    <small>
                      {detail} · {path}
                    </small>
                  </span>
                </label>
                {made && (
                  <button className="text-button" onClick={() => setShown(shown === key ? null : key)}>
                    {shown === key ? "Hide" : made.before === null ? "Show page" : "Show what’s added"}
                  </button>
                )}
                {made && shown === key && <pre className="kb-preview">{addedLines(made.before, made.after)}</pre>}
              </div>
            );
          })}
          <div className="kb-actions">
            <span>
              Pages go where your vault keeps them, in the LLM-wiki layout: meetings in{" "}
              {stage.draft.layout.sources}, people and organisations in {stage.draft.layout.entities}
              {stage.choices.transcript ? `, transcripts in ${stage.draft.layout.raw}/meetings` : ""}.
            </span>
            <button className="text-button" onClick={() => setStage({ step: "idle" })}>
              Discard
            </button>
            <button className="primary-button" disabled={!changes.length} onClick={add}>
              <Check size={14} /> Add to vault
            </button>
          </div>
        </div>
      )}
      {stage.step === "done" && (
        <div className="kb-done">
          <Check size={15} />
          <span>
            Added to {stage.vault}: {stage.count} {stage.count === 1 ? "page" : "pages"} written.
          </span>
          <button className="text-button" onClick={() => void openPage(stage.vault, stage.meeting)}>
            <ExternalLink size={12} /> Open in Obsidian
          </button>
          <button className="text-button" onClick={() => setStage({ step: "idle" })}>
            Done
          </button>
        </div>
      )}
    </div>
  );
}
