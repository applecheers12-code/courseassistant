#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Warning: ffmpeg not found. Install it first with: brew install ffmpeg" >&2
fi

if [ ! -d ".venv" ]; then
  echo "Creating local Python virtual environment (.venv)..."
  python3 -m venv .venv
fi

.venv/bin/pip install --upgrade pip >/dev/null
.venv/bin/pip install -r requirements.txt

echo "Starting Local Whisper server on http://127.0.0.1:8765 ..."
exec .venv/bin/uvicorn server:app --host 127.0.0.1 --port 8765
