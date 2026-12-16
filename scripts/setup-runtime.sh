#!/usr/bin/env bash
# Sets up transcription for development, the same way the app's Install transcription does
# (scripts/fetch-speech.mjs): NVIDIA's NeMo-Speech.cpp release build, the Nemotron 3
# Diarization speaker model and the two speech-to-text models, about 1.5 GB, all under
# .runtime/ (untracked).
set -euo pipefail
cd "$(dirname "$0")/.."
# Optional machine-specific settings (see .env.example).
if [[ -f .env.local ]]; then set -a; source .env.local; set +a; fi
free_kb=$(df -Pk . | awk 'NR==2 {print $4}')
if (( free_kb < 2 * 1024 * 1024 )); then
  echo "Need about 2 GB free on the drive holding $PWD (have $((free_kb / 1024 / 1024)) GB)." >&2
  exit 1
fi
node scripts/fetch-speech.mjs
