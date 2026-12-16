import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type {
  Agent,
  Connection,
  NameSuggestion,
  OdooContact,
  OdooResult,
  Recording,
} from "./types";
import { api } from "./storage";
import { clock } from "./audio";
import { speakerColor } from "./transcript";
const readable = (error: unknown) =>
  String(error instanceof Error ? error.message : error).replace(
    /(Error invoking remote method '[^']+': )?(Error: )+/g,
    "",
  );
const unnamed = (name: string | undefined) => !name || /^Speaker \d+$/.test(name);
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const plain = (markdown: string) =>
  markdown
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
// The text under one "## Heading" of an agent's note.
function section(markdown: string, heading: string) {
  const match = new RegExp(
    `^##\\s*${heading}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`,
    "m",
  ).exec(markdown);
  return match?.[1].trim() || "";
}
// The note Voices prepares for one voice's Odoo contact: the recording, how much they spoke,
// the summary, their action items and what they said. The user edits it before it is sent.
export function draftNote(r: Recording, speaker: string, name: string) {
  const turns = r.turns.filter((t) => t.speaker === speaker);
  const talk = turns.reduce((a, t) => a + t.end - t.start, 0);
  const date = new Date(r.createdAt).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const parts = [
    `Conversation “${r.title}” on ${date} (${clock(r.duration)}), recorded with Voices.\n${name} spoke for ${clock(talk)} (${Math.round((talk / Math.max(1, r.duration)) * 100)}%).`,
  ];
  if (r.summary?.text) {
    const overview = plain(section(r.summary.text, "Overview") || r.summary.text);
    parts.push(
      `Summary\n${overview.length > 1200 ? `${overview.slice(0, 1200)}…` : overview}`,
    );
  }
  const actions = (r.notes?.actions?.text || "")
    .split("\n")
    .filter((l) => /^\s*[-*]\s/.test(l) && fold(l).includes(fold(name)))
    .slice(0, 10)
    .map((l) => `- ${plain(l.replace(/^\s*[-*]\s*/, ""))}`);
  if (actions.length) parts.push(`Action items\n${actions.join("\n")}`);
  const said: string[] = [];
  let used = 0;
  for (const t of turns) {
    const line = `[${clock(t.start)}] ${t.text}`;
    if (used + line.length > 1500) break;
    said.push(line);
    used += line.length;
  }
  if (said.length)
    parts.push(
      `What ${name} said\n${said.join("\n")}${said.length < turns.length ? `\n… and ${turns.length - said.length} more passages in Voices.` : ""}`,
    );
  return parts.join("\n\n");
}
type Choice = number | "create" | "skip";
type Row = {
  status: "unnamed" | "loading" | "ready" | "done";
  candidates: OdooContact[];
  choice: Choice;
  note: string;
  logNote: boolean;
  result?: OdooResult;
};
// Names for each voice, suggestions from the conversation, and syncing voices with Odoo
// contacts. Nothing is renamed or sent to Odoo until the user says so.
export function SpeakersPanel({
  recording,
  agent,
  refresh,
  onRename,
  onRecording,
  onError,
  onNotice,
}: {
  recording: Recording;
  agent?: Agent;
  refresh: unknown;
  onRename: (speakers: Record<string, string>) => void;
  onRecording: (recording: Recording) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const speakers = useMemo(
    () =>
      Object.keys(recording.speakers).filter(
        (s) => !["overlap", "unknown"].includes(s),
      ),
    [recording.speakers],
  );
  const talk = useMemo(() => {
    const total: Record<string, number> = {};
    for (const t of recording.turns)
      total[t.speaker] = (total[t.speaker] || 0) + t.end - t.start;
    return total;
  }, [recording.turns]);
  const [suggestions, setSuggestions] = useState<
      Record<string, NameSuggestion>
    >({}),
    [inferring, setInferring] = useState(false),
    [odoo, setOdoo] = useState<Connection[]>([]),
    [connectionId, setConnectionId] = useState(""),
    [sync, setSync] = useState<Record<string, Row> | null>(null),
    [applying, setApplying] = useState(false);
  const usable = !recording.demo && !!recording.transcribed;
  useEffect(() => {
    api
      .connections?.()
      .then((list) => {
        const found = list.filter((c) => c.kind === "odoo");
        setOdoo(found);
        setConnectionId((current) =>
          found.some((c) => c.id === current)
            ? current
            : found.find((c) => c.id === recording.odoo?.connection)?.id ||
              found[0]?.id ||
              "",
        );
      })
      .catch(() => {});
  }, [refresh]);
  const connection = odoo.find((c) => c.id === connectionId);
  const linked = (s: string) =>
    recording.odoo?.connection === connectionId
      ? recording.odoo.contacts[s]
      : undefined;
  async function infer() {
    setInferring(true);
    setSuggestions({});
    try {
      const found = await api.inferSpeakers!(recording.id);
      const fresh = found.filter(
        (f) => fold(f.name) !== fold(recording.speakers[f.speaker] || ""),
      );
      setSuggestions(Object.fromEntries(fresh.map((f) => [f.speaker, f])));
      if (!found.length)
        onNotice("The conversation doesn’t name any of the voices");
      else if (!fresh.length) onNotice("The names already match the conversation");
    } catch (e) {
      onError(readable(e));
    } finally {
      setInferring(false);
    }
  }
  function use(list: NameSuggestion[]) {
    onRename({
      ...recording.speakers,
      ...Object.fromEntries(list.map((s) => [s.speaker, s.name])),
    });
    setSuggestions((current) => {
      const next = { ...current };
      for (const s of list) delete next[s.speaker];
      return next;
    });
  }
  async function startSync() {
    const named = speakers.filter((s) => !unnamed(recording.speakers[s]));
    const rows: Record<string, Row> = {};
    for (const s of speakers)
      rows[s] = {
        status: named.includes(s) ? "loading" : "unnamed",
        candidates: [],
        choice: "skip",
        note: named.includes(s)
          ? draftNote(recording, s, recording.speakers[s])
          : "",
        logNote: true,
      };
    setSync(rows);
    if (!named.length) return;
    try {
      const found = await api.odooFind!(
        connectionId,
        named.map((s) => recording.speakers[s]),
      );
      setSync((current) => {
        if (!current) return current;
        const next = { ...current };
        named.forEach((s, i) => {
          const link = linked(s);
          let candidates = found[i] || [];
          if (link && !candidates.some((c) => c.id === link.id))
            candidates = [
              { id: link.id, name: link.name, email: "", phone: "", job: "", company: "" },
              ...candidates,
            ];
          const same = candidates.filter((c) => c.same);
          // A contact linked before, else the one contact with the same name, else a new
          // contact when Odoo has nobody like this; with several look-alikes, the user picks.
          const choice: Choice = link
            ? link.id
            : same.length === 1
              ? same[0].id
              : candidates.length === 0
                ? "create"
                : "skip";
          next[s] = { ...next[s], status: "ready", candidates, choice };
        });
        return next;
      });
    } catch (e) {
      setSync(null);
      onError(readable(e));
    }
  }
  const change = (s: string, changes: Partial<Row>) =>
    setSync((current) =>
      current ? { ...current, [s]: { ...current[s], ...changes } } : current,
    );
  const planned = sync
    ? Object.entries(sync).filter(
        ([, row]) => row.status === "ready" && row.choice !== "skip",
      )
    : [];
  const creating = planned.filter(([, row]) => row.choice === "create").length;
  const noting = planned.filter(([, row]) => row.logNote && row.note.trim()).length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const plan = planned.length
    ? `${[
        planned.length - creating &&
          `Links ${plural(planned.length - creating, "existing contact")}`,
        creating && `${planned.length - creating ? "creates" : "Creates"} ${plural(creating, "contact")}`,
      ]
        .filter(Boolean)
        .join(" and ")}${noting ? `, with ${plural(noting, "note")}` : ""}.`
    : "Nothing chosen yet.";
  async function apply() {
    setApplying(true);
    try {
      const steps = planned.map(([s, row]) => ({
        speaker: s,
        note: row.logNote ? row.note : "",
        ...(row.choice === "create"
          ? { create: recording.speakers[s] }
          : {
              contact: row.choice as number,
              contactName: row.candidates.find((c) => c.id === row.choice)?.name,
            }),
      }));
      const { recording: updated, results } = await api.odooApply!(
        connectionId,
        recording.id,
        steps,
      );
      onRecording(updated);
      setSync((current) => {
        if (!current) return current;
        const next = { ...current };
        for (const result of results)
          next[result.speaker] = { ...next[result.speaker], status: "done", result };
        return next;
      });
      const failed = results.filter((r) => !r.ok).length;
      if (failed) onError(`${failed} of ${results.length} couldn’t be added to Odoo. See each voice below.`);
      else onNotice(`Added to ${connection?.name || "Odoo"}`);
    } catch (e) {
      onError(readable(e));
    } finally {
      setApplying(false);
    }
  }
  const open = (id: number) =>
    void api.odooOpen?.(connectionId, id).catch((e) => onError(readable(e)));
  const pending = Object.values(suggestions);
  return (
    <div className="speakers-panel">
      <div className="section-intro">
        <h2>Put a name to each voice.</h2>
        <p>Names apply throughout this recording. Select a name to edit it.</p>
      </div>
      {usable && (
        <div className="speaker-tools">
          {inferring ? (
            <>
              <span className="speaker-tools-status">
                <LoaderCircle className="spin" size={14} />
                {agent?.name || "Your agent"} is listening for names…
              </span>
              <button
                className="text-button"
                onClick={() => void api.cancelSummary?.()}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              className="secondary-button"
              onClick={infer}
              disabled={!api.inferSpeakers || !agent?.path || speakers.length === 0}
              title={agent?.path ? undefined : "Choose an agent in Settings"}
            >
              <Sparkles size={14} /> Suggest names
              {agent ? ` with ${agent.name}` : ""}
            </button>
          )}
          {pending.length > 1 && (
            <button className="text-button" onClick={() => use(pending)}>
              <Check size={13} /> Use all suggestions
            </button>
          )}
          {odoo.length > 0 ? (
            <span className="speaker-tools-odoo">
              {odoo.length > 1 && (
                <select
                  aria-label="Odoo connection"
                  className="language-select"
                  value={connectionId}
                  disabled={!!sync}
                  onChange={(e) => setConnectionId(e.target.value)}
                >
                  {odoo.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                className="secondary-button"
                onClick={startSync}
                disabled={!!sync || speakers.length === 0}
              >
                <RefreshCw size={14} /> Sync with Odoo
              </button>
            </span>
          ) : (
            api.connections && (
              <span className="speaker-tools-hint">
                Add an Odoo connection in Settings to sync voices with your
                contacts.
              </span>
            )
          )}
        </div>
      )}
      {speakers.map((s, i) => {
        const suggestion = suggestions[s],
          link = linked(s);
        return (
          <div className="speaker-block" key={s}>
            <div className="speaker-row">
              <span
                className="avatar"
                style={{
                  color: speakerColor(s),
                  background: `${speakerColor(s)}15`,
                }}
              >
                {i + 1}
              </span>
              <div>
                <input
                  aria-label={`Name for speaker ${i + 1}`}
                  key={`${recording.id}-${s}-${recording.speakers[s]}`}
                  defaultValue={recording.speakers[s]}
                  disabled={recording.demo}
                  onBlur={(e) => {
                    const name = e.target.value.trim() || `Speaker ${i + 1}`;
                    if (name !== recording.speakers[s])
                      onRename({ ...recording.speakers, [s]: name });
                  }}
                />
                <small>
                  Speaker {i + 1} · {clock(talk[s] || 0)} of attributed speech
                  {link && (
                    <>
                      {" · "}
                      <button
                        className="odoo-link"
                        onClick={() => open(link.id)}
                        aria-label={`Open ${link.name} in Odoo`}
                      >
                        Odoo: {link.name} <ExternalLink size={10} />
                      </button>
                    </>
                  )}
                </small>
              </div>
              <div className="speaker-duration">
                <i
                  style={{
                    width: `${Math.min(100, ((talk[s] || 0) / recording.duration) * 100)}%`,
                    background: speakerColor(s),
                  }}
                />
              </div>
            </div>
            {suggestion && (
              <div className="name-suggestion" role="status">
                <Sparkles size={13} />
                <div>
                  <span>
                    Sounds like <strong>{suggestion.name}</strong>
                    <em className={`confidence ${suggestion.confidence}`}>
                      {suggestion.confidence} confidence
                    </em>
                  </span>
                  {suggestion.evidence && <q>{suggestion.evidence}</q>}
                </div>
                <button
                  className="secondary-button"
                  aria-label={`Use ${suggestion.name} for speaker ${i + 1}`}
                  onClick={() => use([suggestion])}
                >
                  Use
                </button>
                <button
                  className="text-button"
                  aria-label={`Dismiss ${suggestion.name}`}
                  onClick={() => {
                    const next = { ...suggestions };
                    delete next[s];
                    setSuggestions(next);
                  }}
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        );
      })}
      {sync && (
        <section className="odoo-sync" aria-label="Sync with Odoo">
          <h3>
            Sync with {connection?.name || "Odoo"}
            <small>{connection?.url}</small>
          </h3>
          <p className="odoo-sync-intro">
            Choose the contact for each voice. Nothing is sent until you press
            Add to Odoo. Notes are logged as internal notes, which Odoo doesn’t
            email to anyone.
          </p>
          {speakers.map((s, i) => {
            const row = sync[s];
            const name = recording.speakers[s];
            return (
              <div className="odoo-row" key={s}>
                <div className="odoo-row-head">
                  <span
                    className="speaker-marker"
                    style={{ background: speakerColor(s) }}
                  />
                  <strong>{unnamed(name) ? `Speaker ${i + 1}` : name}</strong>
                  <small>{clock(talk[s] || 0)} of speech</small>
                </div>
                {row.status === "unnamed" ? (
                  <p className="odoo-muted">
                    Give this voice a name above to look it up in Odoo.
                  </p>
                ) : row.status === "loading" ? (
                  <p className="odoo-muted">
                    <LoaderCircle className="spin" size={12} /> Looking for{" "}
                    {name} in Odoo…
                  </p>
                ) : row.status === "done" ? (
                  <p
                    className={`odoo-result ${row.result?.ok ? "ok" : "bad"}`}
                    role="status"
                  >
                    {row.result?.ok ? (
                      <>
                        <Check size={13} />
                        {row.result.created ? `Created ${name}` : `Linked to ${row.candidates.find((c) => c.id === row.result!.id)?.name || name}`}
                        {row.result.noted ? " and logged the note." : "."}
                        <button
                          className="odoo-link"
                          onClick={() => open(row.result!.id!)}
                        >
                          Open in Odoo <ExternalLink size={10} />
                        </button>
                      </>
                    ) : (
                      row.result?.error
                    )}
                  </p>
                ) : (
                  <>
                    <div
                      className="odoo-choices"
                      role="radiogroup"
                      aria-label={`Odoo contact for ${name}`}
                    >
                      {row.candidates.map((c) => (
                        <label key={c.id}>
                          <input
                            type="radio"
                            name={`odoo-${s}`}
                            checked={row.choice === c.id}
                            onChange={() => change(s, { choice: c.id })}
                          />
                          <span>
                            {c.name}
                            {linked(s)?.id === c.id && <em>Linked before</em>}
                            {c.same && linked(s)?.id !== c.id && <em>Same name</em>}
                            <small>
                              {[c.email, c.phone, c.job, c.company]
                                .filter(Boolean)
                                .join(" · ") || `Contact #${c.id}`}
                            </small>
                          </span>
                        </label>
                      ))}
                      <label>
                        <input
                          type="radio"
                          name={`odoo-${s}`}
                          checked={row.choice === "create"}
                          onChange={() => change(s, { choice: "create" })}
                        />
                        <span>
                          Create a new contact “{name}”
                          {row.candidates.length === 0 && (
                            <small>No contact with this name in Odoo.</small>
                          )}
                        </span>
                      </label>
                      <label>
                        <input
                          type="radio"
                          name={`odoo-${s}`}
                          checked={row.choice === "skip"}
                          onChange={() => change(s, { choice: "skip" })}
                        />
                        <span>Leave out</span>
                      </label>
                    </div>
                    {row.choice !== "skip" && (
                      <div className="odoo-note">
                        <label className="check-row">
                          <input
                            type="checkbox"
                            checked={row.logNote}
                            onChange={(e) =>
                              change(s, { logNote: e.target.checked })
                            }
                          />
                          Log this conversation as a note on the contact
                        </label>
                        {row.logNote && (
                          <textarea
                            aria-label={`Note for ${name}`}
                            value={row.note}
                            rows={7}
                            maxLength={20000}
                            onChange={(e) => change(s, { note: e.target.value })}
                          />
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
          <div className="odoo-actions">
            <span>
              {Object.values(sync).every(
                (r) => r.status === "done" || r.status === "unnamed",
              )
                ? "Done."
                : plan}
            </span>
            <button className="text-button" onClick={() => setSync(null)}>
              {Object.values(sync).some((r) => r.status === "done") ? "Close" : "Cancel"}
            </button>
            <button
              className="primary-button"
              onClick={apply}
              disabled={applying || planned.length === 0}
            >
              {applying ? "Adding…" : "Add to Odoo"}
            </button>
          </div>
        </section>
      )}
      <p className="subtle-note">
        Speaker labels distinguish voices within this recording. Names are
        added by you; suggested names come from what was said, and only after
        you choose to use them.
      </p>
    </div>
  );
}
