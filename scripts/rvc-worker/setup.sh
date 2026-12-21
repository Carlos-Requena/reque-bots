#!/usr/bin/env bash
# Installs the RVC worker under ~/.requena-bots/voice. Safe to run again: it keeps what is already there.
set -euo pipefail

here="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
voice="$HOME/.requena-bots/voice"
venv="$voice/rvc-venv"
azusa="$voice/models/rvc/azusa"
mkdir -p "$voice/rvc" "$azusa"

if command -v uv >/dev/null; then
  [ -x "$venv/bin/python" ] || uv venv --python 3.12 "$venv"
  uv pip install --python "$venv/bin/python" -r "$here/requirements.txt"
else
  [ -x "$venv/bin/python" ] || python3 -m venv "$venv"
  "$venv/bin/python" -m pip install -r "$here/requirements.txt"
fi

"$venv/bin/python" "$here/server.py" --download-only

if ! ls "$azusa"/*.pth >/dev/null 2>&1; then
  "$venv/bin/python" - "$azusa" <<'PYTHON'
import shutil
import sys
import zipfile
from pathlib import Path

from huggingface_hub import hf_hub_download

target = Path(sys.argv[1])
with zipfile.ZipFile(hf_hub_download("Timur04129/AzusaNakano", "AzusaNakano.zip")) as archive:
    for entry in archive.infolist():
        name = Path(entry.filename).name
        if not entry.is_dir() and name.endswith((".pth", ".index")):
            with archive.open(entry) as source, open(target / name, "wb") as output:
                shutil.copyfileobj(source, output)
PYTHON
fi

if [ ! -e "$voice/rvc/run" ] || [ -L "$voice/rvc/run" ]; then
  ln -sfn "$here/run" "$voice/rvc/run"
  echo "RVC worker installed: $voice/rvc/run"
else
  echo "Keeping existing launcher at $voice/rvc/run"
fi
