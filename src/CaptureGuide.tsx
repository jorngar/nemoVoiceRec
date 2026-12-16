import React, { useEffect, useState } from "react";
import { Mic, MonitorUp, X } from "lucide-react";
import { askForMicrophone, microphoneUnasked, support } from "./capture";

const SEEN = "voices.guideSeen";
export const guideNeeded = () =>
  !localStorage.getItem(SEEN) || microphoneUnasked();

// Shown before the browser asks what to share, because one wrong click there (a window
// instead of the screen, or the sound switch left off) loses everyone else on the call.
export function CaptureGuide({
  onShare,
  onMicrophone,
  onClose,
}: {
  onShare: () => void;
  onMicrophone: () => void;
  onClose: () => void;
}) {
  const [hide, setHide] = useState(false);
  const { reach, system } = support();
  // The microphone question comes first, while the person is looking at Voices: once a tab
  // is shared the browser may show that tab instead, with the question waiting behind it.
  const [asking, setAsking] = useState(() => reach !== "none" && microphoneUnasked());
  useEffect(() => {
    // A refusal is explained when recording starts.
    if (asking)
      void askForMicrophone()
        .catch(() => {})
        .then(() => setAsking(false));
  }, []);
  const go = (next: () => void) => {
    if (hide) localStorage.setItem(SEEN, "1");
    next();
  };
  return (
    <div className="settings-overlay" onClick={onClose}>
      <section
        className="settings-panel capture-guide"
        role="dialog"
        aria-modal="true"
        aria-label="Record a call"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <div className="settings-heading">
          <h2>Hear everyone on the call.</h2>
          <button className="icon-button" aria-label="Close" onClick={onClose}>
            <X size={19} />
          </button>
        </div>
        {asking && (
          <div className="setup-banner" role="status">
            <Mic size={15} />
            <span>
              First, allow the microphone: your browser is asking at the top of
              this window.
            </span>
          </div>
        )}
        {reach === "everything" ? (
          <>
            <p className="settings-description">
              Your browser will ask what to share. This way Voices hears every
              app on this computer, including Zoom and Teams.
            </p>
            <ol>
              <li>
                Choose <b>Entire screen</b> and click the picture of your
                screen.
              </li>
              <li>
                Turn on <b>Also share system audio</b>. Without it, Voices only
                hears you.
              </li>
              <li>
                Click <b>Share</b>.
              </li>
            </ol>
            {system === "mac" && (
              <p className="subtle-note">
                The first time, macOS asks to allow your browser in System
                Settings → Privacy &amp; Security → Screen &amp; System Audio
                Recording, and the browser has to be opened again.
              </p>
            )}
          </>
        ) : reach === "none" ? (
          <p className="settings-description">
            This browser can’t share the computer’s sound, so Voices would only
            hear you. To record everyone, open Voices in Chrome or Edge on a
            computer, or use the Voices desktop app. In a room together, your
            microphone is enough.
          </p>
        ) : (
          <>
            <p className="settings-description">
              On this computer, your browser can share the sound of one tab. Open
              the call in this browser first: Google Meet, or Zoom or Teams in
              their web version.
            </p>
            <ol>
              <li>
                Choose the tab with your call (under <b>Chrome Tab</b> or{" "}
                <b>Edge Tab</b>).
              </li>
              <li>
                Keep <b>Also share tab audio</b> on. Without it, Voices only
                hears you.
              </li>
              <li>
                Click <b>Share</b>.
              </li>
            </ol>
            <p className="subtle-note">
              For calls in the Zoom or Teams app, use the Voices desktop app,
              which hears everything this computer plays.
            </p>
          </>
        )}
        <p className="subtle-note">
          {reach === "none"
            ? "Tell everyone they are being recorded."
            : "Only the sound is kept; Voices drops the picture at once. Wear headphones so the others aren’t recorded twice, and tell everyone the call is being recorded."}
        </p>
        <label className="guide-hide" hidden={reach === "none"}>
          <input
            type="checkbox"
            checked={hide}
            onChange={(e) => setHide(e.target.checked)}
          />
          Don’t show this again
        </label>
        <div className="guide-actions">
          <button className="secondary-button" onClick={() => go(onMicrophone)}>
            <Mic size={15} /> Just my microphone
          </button>
          {reach !== "none" && (
            <button
              className="primary-button"
              autoFocus
              disabled={asking}
              onClick={() => go(onShare)}
            >
              <MonitorUp size={15} /> Choose what to share
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
