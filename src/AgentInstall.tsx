import React from "react";
import { Download, LoaderCircle } from "lucide-react";
import type { Agent, AgentInstall } from "./types";

// Install button for an agent Voices can install itself (Kilo Code), with its progress.
export function InstallAgent({
  agent,
  install,
  onInstall,
  onCancel,
}: {
  agent: Agent;
  install: AgentInstall | null;
  onInstall: () => void;
  onCancel: () => void;
}) {
  const mine = install?.id === agent.id ? install : null;
  if (mine?.state === "installing") {
    const percent = mine.total ? Math.floor((100 * (mine.done || 0)) / mine.total) : 0;
    return (
      <div className="agent-install" role="status">
        <LoaderCircle className="spin" size={14} />
        <span>
          {mine.verifying
            ? `Checking ${agent.name}…`
            : `Installing ${agent.name}: ${percent}%${mine.total ? ` of ${Math.round(mine.total / 1048576)} MB` : ""}`}
        </span>
        <button type="button" className="text-button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="agent-install">
      <button type="button" className="secondary-button" onClick={onInstall}>
        <Download size={14} /> {mine?.state === "failed" ? "Try again" : `Install ${agent.name}`}
      </button>
      <span>
        {mine?.state === "failed"
          ? mine.error
          : "Free models, no account needed. About 80 MB, installed for Voices only."}
      </span>
    </div>
  );
}
