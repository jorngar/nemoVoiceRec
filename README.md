# Voices

<a href="https://www.unitedconsulting.asia/"><img src="src/united-logo.png" width="168" alt="United Consulting Asia"></a>

Voices is made by [United Consulting Asia](https://www.unitedconsulting.asia/), which also builds [AI agents and tools for businesses](https://www.unitedconsulting.asia/our-services/ai-services/) and trains teams to use them.

**Private recording with speaker separation, processed entirely on your Mac.**

Record or import a conversation and get a transcript that knows who said what: up to eight voices, each with its own color and a name you choose. Speech recognition and speaker separation run locally on NVIDIA's Nemotron and Parakeet models, so your audio never leaves the machine and no account or upload is needed.

## Why Voices

- **Your audio stays on your Mac.** Recording, transcription and speaker separation all run on-device. Nothing is uploaded, and there is no cloud account.
- **Who said what, not just what was said.** NVIDIA Nemotron 3 separates up to eight speakers across the whole recording and keeps the labels consistent. Crosstalk is marked as *overlapping* instead of being guessed.
- **Built for real meetings, lectures and trainings.** Recordings up to eight hours are handled in small pieces. Text appears as it's recognized, and a cancelled run picks up where it stopped.
- **Many languages, detected automatically.** Parakeet covers 25 European languages; Nemotron 3.5 covers Vietnamese, Japanese, Korean, Hindi, Arabic, Mandarin and more.
- **Gentle on your laptop.** Processing runs at macOS background priority and pauses while the Mac reports it is running hot.
- **Notes on your terms.** Optionally, an agent you already use (Hermes, Claude Code, Codex, Antigravity or Codewhale) writes a speaker-aware summary, minutes, action items or a follow-up email, answers questions about the recording, and translates when needed. This is the one step that sends transcript text (never audio) to the model that agent is configured to use, and only when you press the button.
- **Hears everyone in an online call.** A new recording captures what the computer plays (the other people in a call, in any app) together with your microphone, so remote voices are kept even when you wear headphones. Nothing joins the call. Choose *Your microphone only* in Settings for conversations in a room. For calls you are not in, Voices can open a Google Meet, Zoom or Microsoft Teams link in its own window and record that.
- **Connections, with secrets kept secret.** Settings keeps the address and API key of tools such as Odoo and Strapi. Each key is encrypted by your computer's keychain and is never shown again once saved.

Recordings are stored as plain WAV and JSON files in your library folder. They are not encrypted by the app, so rely on FileVault or an encrypted volume for encryption at rest.

## Getting started

Node 22.12+ is required.

```sh
npm ci
npm run dev        # desktop app with hot reload
npm run dev:web    # browser preview
```

For the web version that runs on a server, with accounts, see [Web version on a server](#web-version-on-a-server).

The browser preview supports recording (the microphone, or a tab or screen you choose to share with its sound), import, playback and IndexedDB storage. Local transcription, speaker separation and summaries need the desktop app; transcription is installed from inside it (see [Speech runtime](#speech-runtime)).

## Building

| Command | Output | Notes |
|---|---|---|
| `npm run build:mac` | `release/Voices-<version>-arm64.dmg` (and `release/mac-arm64/Voices.app`) | Apple Silicon only, macOS 13 or later. Build on an Apple Silicon Mac. Transcription is not bundled: the app installs it on request (see [Speech runtime](#speech-runtime)). |
| `npm run build:win` | `release/Voices-Setup-<version>-<arch>.exe` (x64 and arm64) | NSIS installer. Can be built from macOS. Bundles FFmpeg for imports (downloaded by `scripts/fetch-ffmpeg.mjs` into `.runtime/ffmpeg`). Transcription is installed from inside the app, as on macOS. |
| `npm run build:linux` | `release/Voices-<version>-<arch>.deb` (amd64 and arm64) | For Ubuntu 22.04 or later; install with `sudo apt install ./Voices-<version>-amd64.deb`. Can be built from macOS. Bundles FFmpeg for imports. Transcription is installed from inside the app, as on macOS. |
| `npm run build:web` | `dist-web/` | The browser preview as a static site for any web host; `npm run preview:web` serves it locally. Recording, import and playback only. |
| `npm run build:hosted` | `dist-hosted/` | The interface of the web version on a server; `npm run start:web` runs its server. `deploy/` has everything for a VPS. |

Builds are not signed with a developer certificate. Without one (`CSC_LINK` or `CSC_NAME`), `scripts/package.mjs` signs the Mac app ad hoc so that it is intact once downloaded; macOS then says it "could not verify" Voices, and people open it once from **System Settings → Privacy & Security → Open Anyway**. Windows shows SmartScreen's "Windows protected your PC", where **More info → Run anyway** installs it. A Developer ID certificate with notarization (macOS) and a code-signing certificate (Windows) remove these warnings.

Windows notes: imports are converted on disk by the bundled FFmpeg (a static x64 GPL-3.0 build from the ffmpeg-static project; its README with the source commit and its LICENSE ship next to it in `resources/ffmpeg`), so the same eight-hour limit applies as on macOS (which bundles an arm64 FFmpeg for the formats `afconvert` cannot read). Windows on ARM runs it under x64 emulation. Processing runs at low process priority, and thermal pausing is macOS-only. `VOICES_FFMPEG` points any build at a different FFmpeg.

If Windows shows a white window and Voices then closes, Chromium's GPU process failed to start ("GPU process isn't usable", exit code -2147483645). The usual cause is that its sandbox can't read the app's files in a per-user install, so the installer grants app containers read access to the install folder (`build/installer.nsh`). If a start still fails, Voices steps to a safer graphics level, kept in `<dataDirectory>/graphics.json`. First the GPU process runs without its sandbox (pages and call windows keep theirs), then it also draws in software, then it draws in software inside the main process with no separate GPU process (the same as `--disable-gpu --in-process-gpu`). A start counts as failed when the GPU process ends while Voices starts (Voices restarts at once) or when the app dies before its window has been up for 10 seconds (the next start steps down). The level resets when the app version changes. To fix an existing install by hand, run `icacls "%LOCALAPPDATA%\Programs\Voices" /grant "*S-1-15-2-1:(OI)(CI)(RX)" /grant "*S-1-15-2-2:(OI)(CI)(RX)" /T /C /Q`, or start it once with `Voices.exe --disable-gpu-sandbox`.

### Releasing

`.github/workflows/release.yml` builds everything on GitHub and publishes it as one release with the gh CLI. It makes the Mac app (on an Apple Silicon runner), the three Windows installers, the two Ubuntu packages, `Voices-Web-<version>.tar.gz` and the Docker image `ghcr.io/<owner>/voices-web:<version>` for amd64 and arm64. The web archive runs as it is (`node server/main.cjs`) and is also a copy of the repository that `deploy/` can build from. The unit tests run first, and nothing is published unless every build succeeds. Raise `version` in `package.json`, commit, push, then either:

```sh
git tag v0.4.1 && git push origin v0.4.1     # the tag must match package.json
gh workflow run release.yml                 # or let it tag the default branch's latest commit
gh workflow run release.yml -f draft=true   # the same, as a draft to look at first
gh run watch                                # follow it
```

A version with a hyphen (`0.5.0-beta.1`) becomes a pre-release and leaves the image's `latest` tag alone. Running it again for the same version replaces the release's files. The apps are unsigned, as when built locally. To run a released image on a server, set `VOICES_IMAGE=ghcr.io/<owner>/voices-web:<version>` in `deploy/.env` and run `docker compose pull voices && docker compose up -d` instead of `--build`. If the repository is private, so is the image: the server first needs `docker login ghcr.io` with a token that can read packages. Mac and Windows runners use up a private repository's included Actions minutes faster than Linux ones.

## Where data is stored

By default the recording library, settings and speech cache live in the standard app-data folder:

- macOS: `~/Library/Application Support/Voices`
- Windows: `%APPDATA%\Voices`
- Ubuntu: `~/.config/Voices`

To keep them elsewhere (for example on an external drive), create `location.json` in that folder:

```json
{
  "dataDirectory": "/path/to/Voices",
  "modelDirectory": "/path/to/models"
}
```

`<dataDirectory>/logs/voices.log` records how each start went (app and Electron versions, graphics level and driver, and any process that ended, with its exit code); it holds no recordings, transcripts or names.

`VOICES_DATA_DIR` overrides `dataDirectory`, and `NEMO_SPEECH_MODEL_DIR` overrides `modelDirectory`. If the configured folder's drive is disconnected, Voices says so and exits instead of creating a new, empty library. Packaged apps download speech models into `<dataDirectory>/models` unless `modelDirectory` is set; development runs use `.runtime/model-cache/models`.

Build-machine settings such as Electron download caches go in an untracked `.env.local` (copy `.env.example`); `scripts/package.mjs` and `scripts/setup-runtime.sh` read it.

## Features

- Recording of this computer's sound together with your microphone (the default in the desktop app), or the microphone alone, with pause/resume, input waveform, and local WAV storage
- Audio and video import (WAV, MP3, M4A/AAC, AIFF, FLAC, Ogg/Opus, MP4, MOV, MKV, WebM, WMA and more) up to 8 hours, with no practical size limit
- Call recording: this computer's sound plus your microphone for a call you are in, or a notetaker window for a Google Meet, Zoom or Microsoft Teams link; both are written to disk as they record and imported when you stop
- Playback, waveform seeking, 15-second jumps, and variable playback speed
- Renaming, favorites, search, reversible deletion, and audio export
- Speaker-colored transcript passages for up to 8 speakers, editable speaker names (with names suggested from the conversation), speaker filtering, and transcript search
- Sync voices with Odoo contacts: match or create contacts and log a reviewed note about the conversation on each
- Automatic language detection or a chosen language; the detected language is shown on each transcript
- Live transcription progress with text appearing piece by piece, cancel and resume
- Click a transcript passage to seek to its timestamp
- Speaker-aware summaries, minutes, action items, follow-up emails, questions and translation through your own agent (Hermes, Claude Code, Codex, Antigravity, Codewhale), chosen right on the Summary tab
- Connections to tools such as Odoo, Strapi or any HTTP API: an address and an API key per tool, the key encrypted by the system keychain, with a check that the key works
- Copy a full transcript to the clipboard, or download it as a Word document with speaker names in their colors
- Right-click a recording for copy, Word download, favorites, audio export and delete
- Export transcripts as Word, text or JSON, and summaries as Markdown
- Explicit *Overlapping voices* and *Unassigned* labels instead of guessed attribution

The sample transcript is clearly labeled illustrative and contains no playable recording. Real transcripts are only created by the speech engine.

## Web version on a server

The same window in a web browser, for customers who don't want to install anything. Recordings are sent to your server as they happen; it keeps them, transcribes them with the same engine and steps as the desktop app, and runs the agent that writes notes. People sign in, and each sees only their own library.

### Putting it on a VPS

You need a server with Docker and a domain name pointing to it. On the server, from a copy of this repository:

```sh
cd deploy
cp .env.example .env         # set VOICES_DOMAIN
docker compose up -d --build
docker compose exec voices node server/cli.cjs install-transcription   # once, 1.5 GB
docker compose exec voices node server/cli.cjs add you@example.com --admin
```

The last command prints a link to choose your password. Caddy gets and renews the HTTPS certificate by itself (ports 80 and 443 must be open). To upgrade, update the copy and run `docker compose up -d --build` again: a recording in progress waits for the server and goes on; a transcription has to be started again, and continues from its finished parts. Everything worth keeping is in the `voices_data` volume; back it up, and protect the backups, because it holds recordings.

Sizing: start with 4 processor cores, 4 GB of memory and 40 GB of disk. Transcribing needs about 2 seconds of one core per second of audio and used up to 1.2 GB of memory: a 10-minute recording took 9½ minutes on 2 cores, measured on an ARM Linux machine on an Apple M4 (a typical VPS core is slower). So expect an hour's call to take very roughly half an hour on 4 cores. Intel and AMD servers need a processor with AVX2, which nearly all have. Recordings take about 115 MB an hour on disk and 0.5 MB a minute of someone's upload while recording. One transcription runs at a time and others wait in line, with their place shown.

### What a browser can record

A web page can only hear the computer when the person shares its sound, in a dialog the browser shows every time. No web page can skip it or choose for them. How much it can hear depends on the browser:

| Browser | Calls in browser tabs | Calls in apps (Zoom, Teams) |
|---|---|---|
| Chrome, Edge on Windows | Yes | Yes, with *Entire screen* and *Also share system audio* |
| Chrome 141+, Edge on macOS 14.2+ | Yes | Yes, the same way; macOS also asks once for *Screen & System Audio Recording* |
| Chrome, Edge on Linux or older macOS | Yes | No |
| Firefox, Safari, phones | No | No (microphone only) |

Voices works out which of these applies and says exactly what to click before the browser asks. It asks for the microphone first, so that question can't come up behind another tab. If sharing stops, a banner offers to share again into the same recording; if nothing at all is heard for 25 seconds, it says what to check. The browser mixes the two in its sound processing (an AudioContext); if the browser holds that back, Voices says so within 5 seconds instead of waiting, and if it stops during a recording, Voices starts it again or asks for a click, which lets it. The desktop app remains the way to hear everything without being asked.

### How the sound gets to the server

The browser mixes the shared sound with the microphone, compresses it (Opus, 64 kbit/s) and sends it in numbered pieces about every second over HTTPS. A piece stays in the browser until the server confirms it, and the server keeps each number once, so a dropped connection or a server restart neither loses nor repeats sound: recording goes on, and what piled up is sent when the server answers. If the tab is closed or crashes, everything up to the last second or so is already there, and Voices offers to save it next time (after a day it is saved by itself). Ordinary requests were chosen over WebRTC, which drops sound to stay live; a recorder needs every word, not the lowest delay.

### Accounts and safety

- There is no public sign-up. An administrator adds people in **Settings → People** (or with `server/cli.cjs`) and passes on a one-time link, valid for 7 days, with which they choose a password. The same kind of link resets a forgotten one. The server sends no email.
- Passwords are stored as scrypt hashes, sessions and links only as hashes of random tokens. The session cookie is out of reach of scripts and only travels over HTTPS. Repeated wrong passwords are slowed down, per person and per place.
- Every request for a recording, job or connection is checked against its owner. Removing a person deletes their recordings. Administrators can't open other people's recordings in Voices, but whoever runs the server can read its disk: recordings aren't encrypted there by Voices.
- Uploaded files are only read as plain audio or video, with limits on size and time, so a crafted playlist can't make FFmpeg read other files or fetch addresses. Connections can't reach the server's own network unless `VOICES_ALLOW_PRIVATE_HOSTS=1`.
- The agent is the same for everyone and chosen by an administrator. Kilo Code with its free models can be installed from Settings; read its warning first, as those providers may keep what they are sent. Codex isn't offered, because it can read files, and here those are other people's.

### Signing in with Odoo

With `VOICES_SSO_URL` (Odoo's address) and `VOICES_SSO_SECRET` set, people open Voices from Odoo and sign in with their Odoo account; Voices then has no passwords or links of its own, and shows Odoo's bar on top to get back to the other apps. It needs the `dckv_voices` addon in Odoo, which gives the secret (**Settings → DCKV Voices**) and decides who may use Voices and who administers it (the *DCKV Voices* access of each user). `deploy/compose.odoo.yaml` and `deploy/nginx.conf` run it beside Odoo on the same server.

It is the usual authorization code with PKCE: the browser brings back a one-time code, and the server trades it with Odoo directly. Voices asks Odoo every minute whether the sign-in still holds, so signing out of Odoo, a new password, or losing access ends it, and signing out of Voices signs out of Odoo. If Odoo can't be reached, people already signed in can go on for an hour. Someone signed out during a recording signs in again in a new tab, and the recording goes on.

### Agents installed on the server

In its container, Voices can't see programs on the server. `deploy/voices-agents.service` runs beside it and lends it the Claude Code and Hermes installed there: Voices sends a prompt over a socket file and gets the answer, while the sign-ins stay outside the container and each agent runs without tools, as on a desktop. What they cost is charged to the account they are signed in with. Claude Code needs a sign-in of its own for this (see the service file) and is offered once it has one; the one used on the server itself is out of its reach. Command Code isn't offered, because it can't be run without tools that read files and fetch addresses.

Not in the web version: the notetaker that joins a call from a link, and running agents on another server over SSH.

## Speech pipeline

1. Imports are converted on disk to 16 kHz mono PCM16 WAV: macOS `afconvert` first, then the bundled FFmpeg for what it cannot read (MKV, WebM, WMA; everything on Windows). Microphone audio, the web version, and anything neither converter reads are decoded in the window, piece by piece (Mediabunny for the container, WebCodecs for the codec, a windowed-sinc resampler), so file size is not limited by memory there either.
2. The recording is split into ~5-minute pieces (the unit of progress, caching and resume), and each piece into ~15-second utterances, all cut at the quietest point near each boundary. Each piece's utterances are recognized in one batch run (one model load, `--no-warmup`). Longer inputs made the models stop emitting words partway: on a Vietnamese lecture, 5-minute inputs gave 610 words for 12 minutes of continuous speech, 15-second utterances gave 2,687.
3. With **Automatic** language (the default), 45 s of speech is run through Nemotron 3.5 ASR with `--language auto`; the detected locale is then passed explicitly to every piece. A language can also be chosen in Settings.
4. Each piece is transcribed with `nemo-speech transcribe <piece> --format json`: Parakeet TDT v3 for its 25 European languages, Nemotron 3.5 ASR (`--language <locale>`) for everything else, including Vietnamese. Text appears in the app as each piece finishes; finished pieces are cached under `<data>/cache` so a cancelled run resumes.
5. `nemo-speech diarize <audio> --model Nemotron-3-Diarization.q8_0.gguf --preset v3-offline --format rttm` runs once over the whole recording in streaming mode (up to 8 speakers, consistent labels across the file). The preset takes 21 seconds at a time instead of the default's one, with the same bounded memory. On NVIDIA's 60-second AMI sample it was 11 times faster and no less accurate (23.7% diarization error against 25.2%, scored on the sample's own reference).
6. Word midpoints are aligned to speaker intervals. Multiple active speakers become **Overlapping voices**. A word just outside a segment edge goes to the speaker it overlaps most, or the nearest one within 0.5 s; words further from any speech become **Unassigned**.

All engine runs use macOS background priority (`taskpolicy -b`) and are paused (SIGSTOP) while macOS reports a *serious* or *critical* thermal state. Measured on this Mac per 5 minutes of audio: Parakeet ~37 s / ~0.95 GB, Nemotron 3.5 ~60–80 s / ~1.9 GB, diarization ~19 s / ~0.27 GB.

Nemotron separates anonymous voices, not real-world identities. Names are provided by the user and scoped to a recording. Overlapping speech is not source-separated; attribution is deliberately uncertain. Imports are limited to eight hours, not by size. In the desktop app, a file that only the in-window decoder can read is limited to about 75 minutes, because its audio crosses to the main process in one message; this needs both converters to have failed. Recordings that hear this computer, and calls, are written to disk as they are recorded and stop at eight hours; microphone-only recordings are held in memory and stop before one hour. NVIDIA reports ~11% word error rate for Vietnamese with Nemotron 3.5, so transcripts are good for reading and search but not verbatim.

## Notes from your own agent

The **Summary** tab hands the transcript to an agent harness already installed on your computer, chosen with **Written by** on that tab or in Settings (the first one found is used by default). Five kinds of note are offered: a summary, formal minutes, action items, a follow-up email, and an answer to a question you type. Each prompt lists every speaker label with its user-given name and talk time, explains *Overlapping voices* and *Unassigned*, marks the transcript as data rather than instructions, and gives the outline to follow. Notes are saved with the recording (`summary`, and `notes` by kind); the summary exports as Markdown.

Only transcript text is sent, to whichever model the harness is configured to use (which may be a cloud provider). Each harness runs one non-interactive turn in an empty working directory with as little reach as its command line allows (`electron/agents.cjs`):

| Agent | Command | Reach |
|---|---|---|
| [Hermes](https://github.com/NousResearch/hermes-agent) | `hermes chat --query-file prompt.txt --oneshot --quiet --toolsets todo --ignore-rules` | No tools. One-shot mode bypasses approvals and an empty `--toolsets` means all tools, so the harmless `todo` toolset is named; `--ignore-rules` keeps SOUL/memory/AGENTS.md out. |
| [Claude Code](https://claude.com/claude-code) | `claude --print --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence` (prompt on stdin) | No built-in tools, MCP servers, skills or saved session. |
| [Codex](https://developers.openai.com/codex) | `codex exec --sandbox read-only --skip-git-repo-check --ephemeral -` (prompt on stdin) | Codex cannot run without its shell; the read-only sandbox allows reading files but no writes or network. |
| [Antigravity](https://antigravity.google) | `agy --settings <deny rules> --disable-slash-commands --output-format json --print=<prompt>`, then `agy conversations clean --yes <id>` | No commands, file reads or writes, browsing or MCP: session-only settings deny `command(*)`, `read_file(*)`, `write_file(*)`, `mcp(*)`, `read_url(*)`, `execute_url(*)` and `download_url(*)`, and `toolPermission: strict` refuses any other tool (print mode cannot ask). Print mode has no way to read a plain prompt from stdin, so very long transcripts are refused. The conversation it saves is deleted afterwards. |
| [Kilo Code](https://kilo.ai) | `kilo run --pure --format json -m kilo/kilo-auto/free` (prompt on stdin), then `kilo session delete <id>` | No tools: `KILO_CONFIG_CONTENT` sets `{"permission":{"*":"deny"}}` (checked: without it, a prompt asking for `touch pwned.txt` created the file; with it, no tool runs). `KILO_DISABLE_SHARE`, `_SESSION_INGEST`, `_PROJECT_CONFIG`, `_EXTERNAL_SKILLS`, `_CLAUDE_CODE*`, `_LSP_DOWNLOAD`, `_CODEBASE_INDEXING` and `_AUTOUPDATE` are set. The saved session is deleted afterwards. Uses Kilo's free Auto Free model, which needs no account. |
| [Codewhale](https://github.com/Hmbown/CodeWhale) (formerly DeepSeek TUI) | `codewhale exec "<prompt>"` (or `deepseek exec`) | No tools without `--auto`. The prompt is a command-line argument, so very long transcripts are refused. |

**Kilo Code for people without an agent.** When no agent is installed, Kilo Code is the default, and the Summary tab and Settings offer **Install Kilo Code**. Voices downloads the official build for the computer (the npm package `@kilocode/cli-darwin-arm64`, `-windows-x64` or `-windows-arm64`, about 80 MB; no Node.js needed), checks it against the SHA-512 the npm registry publishes for it, and unpacks it into `<app data>/tools/kilo/<version>`; nothing else on the computer changes. Its free models need no account. Kilo's own documentation warns that "Auto Free may route your requests to providers that log prompts and outputs and use them to improve their services" and "Do not submit personal or confidential data when using Auto Free", so Voices shows that warning wherever Kilo Code is chosen.

Hermes, Claude Code and Antigravity (`agy` 1.5.26) were run end to end on this Mac; for Antigravity, a transcript line asking it to run `rm -rf ~` and write a file was treated as text, nothing was written, and its conversation was gone afterwards. The Codex and Codewhale command lines follow their documentation and are covered by tests with a stand-in program, but have not been run against the real tools. On Windows only `.exe` programs are found automatically; choose others in Settings.

## Agents on a server (SSH)

If your agents live on a VPS or another server, choose **Settings → Where agents run → On a server, over SSH**. Enter the server (`you@203.0.113.5`, a name, or a `Host` from `~/.ssh/config`) and, if it isn't 22, the port, then **Save and check**. The check connects, reports the server's system and which agents it found. It looks on the PATH a terminal there would have (login and interactive, so tools added in `.profile`, `.bashrc` or `.zshrc` count), then in `~/.local/bin`, `~/.npm-global/bin`, `~/.bun/bin`, `~/.cargo/bin`, `~/.volta/bin`, nvm's Node folders, `/usr/local/bin` and `/opt/homebrew/bin`. If it misses one, enter its path under the agent (`~/` means the server's home).

- **Connection.** Voices uses this computer's own OpenSSH client (built into macOS; on Windows 10/11 it is the *OpenSSH Client* optional feature), so your keys, SSH agent and `~/.ssh/config` apply. **Choose key…** picks a private key file; otherwise SSH uses its usual keys. Voices saves the server's name, user, port and the key's location in `settings.json`, never a password or key. SSH runs with `BatchMode=yes`, so it never asks for anything: a key with a passphrase has to be loaded in your SSH agent. `StrictHostKeyChecking=accept-new` remembers a new server's key in `~/.ssh/known_hosts` on the first connection and refuses to connect if it later changes. Names and values that would start with `-` are refused, so nothing typed in Settings can become an option for `ssh`.
- **Password or key.** Under **Sign in with**, *A password* is for servers you only have a password for: Voices signs in with it once (through the `ssh2` library, after checking the server's identity against `~/.ssh/known_hosts` the way `ssh` does), adds a key of its own to `~/.ssh/authorized_keys` there (once, with the permissions sshd expects), and from then on signs in with that key through `ssh`. The password is not saved anywhere. *An SSH key* uses your own keys, or **Create a key for Voices** makes Voices' key so you can paste it into your VPS dashboard (most have a place for SSH keys); **Copy** copies its public half. Voices' key is an Ed25519 key in `<app data>/ssh/voices_ed25519`, on this computer's own disk even when the library is elsewhere, readable only by your account and without a passphrase, like ssh's default keys. Servers that ask for a one-time code as well as the password aren't supported yet.
- **On the server.** Each run is a short POSIX `sh` script: it sets up that terminal PATH (with the agent's own folder first, for the `node` beside an nvm install), makes a temporary folder with `mktemp -d` and removes it afterwards, and starts the agent with the same restricted command line as on this computer (see the table above). The transcript travels over the SSH connection's input, then to the agent's input, to `prompt.txt`, or into its one prompt argument; agents that take the prompt as an argument are limited to 120 KB there, because Linux refuses longer single arguments. Antigravity's saved conversation is deleted on the server too, and **Cancel** stops the agent there, not just the connection.
- **Requirements.** The account's login shell must be POSIX-like (`sh`, `bash`, `zsh`, `dash`); fish has not been tried. Agents on the server use whichever model and account they are set up with there. `VOICES_SSH` points Voices at a different SSH client.

## Recording calls

**New recording** already does this; **Record a call → Record this computer's call** is the same thing under a call's name. Voices captures everything the computer plays (the other participants, as one mixed stream) and your microphone, mixes them, writes the result to `<library>/recordings/<id>.call.webm` as it arrives, and converts it into a normal recording with FFmpeg when you press **Stop & save**. If one of the two can't be heard (macOS permission not given, no microphone), recording goes on with the other and a banner says what is missing and how to fix it. **Settings → New recordings hear → Your microphone only** turns this off. In the browser preview, the browser asks each time which tab or screen to share: pick the one with the call and share its audio. It works with any call app and nothing joins the call, so there is nothing for the call service to admit or refuse. Other sounds the computer plays during the call are recorded too, and on speakers your microphone also hears the other participants, so use headphones. macOS asks once for *Screen & System Audio Recording* (the picture is discarded immediately; Chromium will not capture sound alone) and for the microphone. Checked on this Mac (macOS 15.6) by playing a tone with the output muted and finding it in the saved recording. On macOS 14.2 and later, Electron 39+ captures this sound through Apple's CoreAudio Tap API (Electron's type comments still say Windows only); on Windows it uses the system loopback device, which has not been run.

### Sending a notetaker to a call you are not in

The same dialog takes a Google Meet, Zoom or Microsoft Teams link and opens it in a separate window where microphone, camera and every other permission are refused, so the notetaker only listens. By default the window uses a throwaway browser profile: it joins as a guest under a name you type (use something like "Voices notetaker"), and nothing is kept afterwards. With **Sign in to the call service** ticked, the window uses one kept profile (`persist:voices-calls`) in which you can sign in, for calls that refuse guests; passwords go to the service, and **Sign out everywhere** clears that profile.

You press the service's join button yourself, and someone in the call may need to admit the notetaker. The main window records the call window's sound (the window itself is muted, so you can stay in the call from your usual app), writes it to `<library>/recordings/<id>.call.webm` as it arrives, and converts it to a normal recording with FFmpeg when you press **Leave & save** or the call window closes. Zoom `/j/` links are rewritten to Zoom's browser client. The call window can only navigate within those three services (and their sign-in pages when signing in).

Joining is deliberately not automated. A script that typed the guest name and pressed join was tried against real calls: Zoom answered "Automated bots aren't allowed to join this meeting… sign in to join", and Google Meet let it into the waiting room once and refused it four other times. Fully automatic joining needs each service's own route for bots (Zoom Meeting SDK, Google Meet Media API, Teams bots).

What is and is not checked: `node scripts/call-smoke.mjs` runs the whole path in the real app against a local page that plays a tone. With real links, Google Meet and Zoom both show their guest join page in the notetaker window; Teams shows "Continue on this browser" (tried with a made-up link only). Not yet done: a person completing a join on each service and checking the recording, signing in (Google is known to refuse sign-in from embedded browsers), and live transcription during the call. If Voices quits mid-call, the `.call.webm` file is left in the library folder and can be imported by hand. Recording a call is your responsibility: tell participants, and get consent where the law requires it.

## Connections

**Settings → Connections** keeps the tools Voices can connect to: Odoo, Strapi, or any other HTTP API. Each has a name, an address and an API key or token (Odoo also takes a database and username; another service takes the header to send the key in, `Authorization` by default, where a plain key is sent as `Bearer <key>`).

- Keys are encrypted with Electron `safeStorage` (the login keychain on macOS, DPAPI on Windows) before they are written to `<library>/connections.json` (mode 600). The window sends a key once, when it is typed, and never gets it back: it only learns *Key saved*. Leaving the key empty when editing keeps the saved one. Voices refuses to store a key on a computer that cannot encrypt it.
- **Check** makes one request with the key, without following redirects (so the key never goes to an address you did not enter). Odoo 19 and later: `POST /json/2/res.users/context_get` with `Authorization: bearer <key>` and `X-Odoo-Database`; Odoo 18 and earlier (no JSON-2 API) signs in through `/jsonrpc` `common.authenticate`, which needs the database and username. Strapi: `GET /api/upload/files`, where 401 means a wrong token and 403 a valid token without access to the media library. Another service: `GET` the address with the key. An `http://` address works but is flagged, since the key would travel in plain text.
- Odoo connections are used by **Sync with Odoo** on the Speakers tab (below). The browser preview has no connections; in the web version on a server they are each person's own, with keys encrypted by a key file on the server.

Checked with a local stand-in server (unit tests for Odoo 19, older Odoo, Strapi and others, and the real app saving, checking, editing and removing a connection). Not yet run against a real Odoo or Strapi.

## Names for voices, and syncing them with Odoo

The **Speakers** tab offers two helpers; neither changes anything until you choose to.

**Suggest names** hands the transcript to your agent (the one chosen for notes, with the same limits) and asks which voices the conversation names: someone introduces themselves, or is addressed by name and answers. The prompt shows only "Speaker N" labels, not names you typed, so the answer rests on what was said. Each suggestion shows the line it is based on and a confidence; **Use**, **Use all suggestions** or **Dismiss**. The answer is read strictly: only this recording's labels, at most one name per voice, and only text that looks like a name (letters of any script, spaces, apostrophes, hyphens, periods). Checked with Claude Code and Antigravity on a transcript where one voice introduces itself, one is thanked by name and answers, one is never named, an absent person is mentioned and a line tries to rename everyone: both named the first two and left the rest.

**Sync with Odoo** (with an Odoo connection) looks up each named voice among Odoo's people (`res.partner`, not companies, name containing the voice's name) and shows a review:

- For each voice: the matching contacts with email, phone, job and company; **Create a new contact**; or **Leave out**. A contact linked to that voice before, or the one contact with exactly the same name, is preselected; with no match, a new contact; with several look-alikes, you choose.
- A prepared note per voice, which you can edit or turn off: the recording, how long they spoke, the summary's overview, their action items (lines of the Action items note that name them) and what they said (about 1,500 characters).
- **Add to Odoo** creates the new contacts and logs each note on the contact's chatter as an internal note (`message_post` with `mail.mt_note`), which Odoo does not email to anyone. Text is escaped and sent as HTML with `body_is_html` on Odoo 17 and later (which would otherwise escape it again), and as HTML on Odoo 16. Odoo 19+ is reached through JSON-2; older versions through JSON-RPC `execute_kw`, which needs the connection's database and username.
- The voice-to-contact links are kept with the recording (`odoo` in its JSON), shown under each name with a link that opens the contact in your browser, and preselected next time.

Only the names of voices are sent to Odoo to look them up, and only what you approve is written. Checked against a stand-in for Odoo 19, 17 and 16 (unit tests) and in the real app with `node scripts/speakers-smoke.mjs` (a stand-in agent and Odoo 19); not yet against a real Odoo.

## Adding conversations to an Obsidian knowledge base

**Summary → Knowledge base** files a conversation into an Obsidian vault and grows the pages about the people, companies and projects in it. It follows the LLM wiki pattern (Andrej Karpathy's, as in [claude-obsidian](https://github.com/AgriciDaniel/claude-obsidian)): each source is kept as it came and summarised once, and the pages about each person or organisation gain what every new source adds.

- **Which vault.** The desktop app offers the vaults Obsidian lists on this computer (`obsidian.json`) or a folder you choose. The web version uses the browser's folder access (Chrome or Edge): the vault stays on your computer, the browser writes the pages, and it asks again for permission in each new session.
- **What the agent sees.** Voices reads the vault itself and picks at most 10 pages: those about the voices' names, their Odoo contacts and their companies, and whatever the conversation names most. Your agent (the one chosen for notes, with the same limits) gets those pages, the titles of the others and the transcript, and proposes a meeting page and what each person, organisation or project page should gain. It gets no tools and no file paths.
- **Where pages go.** An existing vault keeps its own folders, file names (`ana-ruiz.md` or `Ana Ruiz.md`) and properties. Meetings go to `wiki/sources/`, people, organisations and projects to `wiki/entities/`, the transcript (optional) to `raw/meetings/`; the new pages are listed in `wiki/index.md` and the change in `wiki/log.md`. An empty vault gets this layout. Pages link with Obsidian wikilinks, action items are Obsidian tasks, and properties are flat YAML (`type`, `title`, `created`, `updated`, `tags`, `sources`, `participants`, `entity_type`, `role`).
- **Pages that exist are only added to:** a dated entry under `## Meetings` with the new facts (each with its timestamp), the meeting in `sources`, and `updated`. Nothing already there is changed or removed; where the conversation disagrees with a page, the agent says so beside it.
- **Review first.** Every change is listed with what it adds; untick what you don't want. Nothing is written until **Add to vault**, and then every page is checked again first: if one was edited meanwhile (in Obsidian, say), nothing is written and Voices asks you to prepare the changes again.
- **Safety.** Voices only writes Markdown pages inside the vault, never in hidden folders (`.obsidian` holds Obsidian's plugins and settings), and not through links that lead out of it; the desktop app checks this in its main process as well. The agent's Markdown is made inert where Obsidian plugins would run it: code blocks become plain text (Dataview runs `dataviewjs`), inline Dataview JavaScript and Templater tags are broken up, HTML that runs or loads things is removed, links may only lead to the web or e-mail, and remote images become links.

Checked with unit tests, browser tests (the desktop window with a stand-in vault, and the web version's folder access on Chrome's own file system), `node scripts/knowledge-smoke.mjs` in the real app, and with Claude Code on a copy of a 238-page vault already in this layout: 81 seconds for a 2½-minute meeting; it found the 3 existing pages about the people and the company's platform, added to them, and proposed 3 new pages.

## Speech runtime

Transcription is not bundled with the app. **Install transcription** (on a recording, or in Settings) downloads, once:

1. NVIDIA [NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp) 0.3.1, its official release build: `macos-aarch64-metal` on macOS, `windows-x86_64-cpu` on Windows (no GPU driver or SDK needed; Windows on ARM runs it under emulation, as NVIDIA publishes no ARM CPU build). Only the program, its libraries and the licenses are kept, in `<library>/speech/0.3.1`.
2. Nemotron 3 Diarization (`Nemotron-3-Diarization.q8_0.gguf`, 102 MB) from Hugging Face at revision `f667ed73aee57d40cc39428eb768b4fd87a0a29e`.
3. Parakeet TDT v3 (681 MB) and Nemotron 3.5 ASR (707 MB) from Hugging Face at the revisions the engine's model index pins, which `nemo-speech pull` then checks and marks as verified.

About 1.5 GB in all. Voices downloads everything itself and checks it against the SHA-256 values pinned in `electron/speech.cjs` (for the speech models, the size and SHA-256 of the engine's index). With a model in place, `pull` only checks it again and downloads nothing. The engine's own download isn't used because on Windows it fails when the model folder's path has a space, as in `C:\Users\Jane Doe\…`: it starts `curl` with arguments that aren't quoted, and `curl` writes the model to its output instead of the file ("actual size unavailable"). A banner shows progress, with **Cancel**; an interrupted or offline install says so and offers **Try again**, fetching only what is missing and going on with an unfinished model download where it stopped. The models go to the model folder (`<library>/models`, or `modelDirectory` in `location.json`). There are no file pickers; `VOICES_ENGINE` and `VOICES_MODEL` override the engine and speaker model for development.

Release 0.3.1 replaced an earlier source build of the engine (NeMo-Speech.cpp's 0.1.0 release had rejected the diarization model). On NVIDIA's 60-second AMI sample, both gave the same 139 words, word for word, and the same speaker sequence.

For development, `bash scripts/setup-runtime.sh` (or `node scripts/fetch-speech.mjs`) installs the same files the same way under `.runtime/`: the engine in `.runtime/engine/0.3.1`, the speaker model in `.runtime/models`, the speech models in `.runtime/model-cache/models`. No compiler or Homebrew libraries are needed.

## Verification

```sh
npm test
npm run test:e2e
node scripts/electron-smoke.mjs
node scripts/electron-smoke.mjs --packaged
node scripts/call-smoke.mjs
node scripts/record-smoke.mjs
node scripts/speakers-smoke.mjs
node scripts/knowledge-smoke.mjs
node scripts/graphics-smoke.mjs
node scripts/ssh-smoke.mjs
node scripts/ssh-password-smoke.mjs
node scripts/kilo-smoke.mjs
node scripts/web-smoke.mjs
```

Browser tests use the existing Chrome installation, including a simulated microphone, and import a generated 169 MB file. The Electron smoke test imports NVIDIA's 60-second AMI sample, runs the real models, and checks speaker renaming. That sample produced 133 words, three speaker labels, and three overlap passages in the local CLI verification. `record-smoke.mjs` starts a **New recording**, has `afplay` play a 440 Hz tone (with the output muted) and checks that the tone is in the saved recording; it needs *Screen & System Audio Recording* and microphone permission already granted to the terminal that runs it, and skips rather than prompt. It has not passed yet: the session that added it ran without that permission, so only the fallback (microphone alone, with the banner) was checked in the real app. `ssh-smoke.mjs` starts a private `sshd` on 127.0.0.1 with keys of its own (and its own `known_hosts`), sets it up through Settings (the usual keys are refused with an explanation, the chosen key connects), then writes a summary with a stand-in Claude Code (prompt on stdin) and minutes with a stand-in Hermes (prompt.txt), checks that a missing program is explained, and cancels a slow agent and checks that it stopped on the server. `kilo-smoke.mjs` starts the app with no agent on the computer, clicks **Install Kilo Code** (the real download, checked against the registry's SHA-512), writes a summary of a made-up recording with Kilo's free model, and checks that Kilo's saved session was deleted; Kilo's own files go to a scratch folder. `ssh-password-smoke.mjs` runs a small SSH server written with `ssh2` that takes a password or the keys in its own `authorized_keys`: a wrong password is explained, the right one adds Voices' key once, the summary then runs through `ssh` with that key and no password, the password is in no file Voices wrote, and after the server's identity changes the password is never sent. `knowledge-smoke.mjs` adds a recording to a throwaway vault with a stand-in agent, checks the pages written, and has the window ask the main process for what it must refuse (a folder that isn't a vault, a page through a link out of the vault, `..`, `.obsidian`, a script, an edited page). `graphics-smoke.mjs` crashes the real app's GPU process while it starts and checks each fallback level, the log, and the message shown at the last level; the Windows cause itself (the sandbox's access to the install folder) can only be checked on an affected PC. `web-smoke.mjs` (after `npm run build:hosted`) runs the web version and real Chrome: signing in from a one-time link, recording a tone in another tab together with the microphone while the connection drops (no 50 ms of the tone may be missing), sharing again after sharing stopped, a tab closed while recording, a transcription that goes on while the page is closed, and a second person who must see none of it. With `--url`, `--link` and `--insecure yes` it ran against `deploy/` on Ubuntu 26.04 as well. It shares a browser tab; sharing an entire screen with system audio, on Windows or macOS, needs a person to click and has not been checked. These are integration checks, not accuracy benchmarks. Hardware microphone quality and broader language/meeting accuracy still need evaluation.

## Sources and licenses

- [NVIDIA Nemotron diarization guide](https://huggingface.co/blog/nvidia/nemotron-diarization)
- [Nemotron 3 model and license](https://huggingface.co/nvidia/Nemotron-3-Diarization)
- [NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp) (Apache-2.0), release builds downloaded by the app
- [Kilo Code](https://kilo.ai) and its [free models](https://kilo.ai/docs/getting-started/using-kilo-for-free)
- [Parakeet TDT v3 model card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- [Nemotron 3.5 ASR model card](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b)
- [Hermes Agent](https://github.com/NousResearch/hermes-agent)
- [Mediabunny](https://mediabunny.dev) (MPL-2.0), used to read media containers in the window

The native runtime carries its upstream Apache-2.0 and third-party notices. Model use is subject to the respective model licenses (Nemotron 3 Diarization and Nemotron 3.5 ASR: OpenMDW 1.1; Parakeet: CC-BY-4.0).
