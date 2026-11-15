#!/usr/bin/env bash
# Pone la misma versión en todos los manifiestos (el actualizador compara la de tauri.conf.json).
#   scripts/set-version.sh 1.0.0      cambia la versión
#   scripts/set-version.sh --check    comprueba que todas coinciden
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
python3 - "$ROOT" "${1:---check}" <<'PY'
import json, re, sys
from pathlib import Path
root, arg = Path(sys.argv[1]), sys.argv[2]
files = {
    "app/package.json": r'(\n  "version": ")([^"]+)(")',
    "app/src-tauri/tauri.conf.json": r'(\n  "version": ")([^"]+)(")',
    "app/src-tauri/Cargo.toml": r'(\[package\]\nname = "[^"]+"\nversion = ")([^"]+)(")',
    "backend/pyproject.toml": r'(\[project\]\nname = "[^"]+"\nversion = ")([^"]+)(")',
    "backend/app/core/config.py": r'(\nAPP_VERSION = ")([^"]+)(")',
}
found = {}
for rel, pat in files.items():
    m = re.search(pat, (root / rel).read_text())
    if not m:
        sys.exit(f"✘ No encuentro la versión en {rel}")
    found[rel] = m.group(2)
if arg == "--check":
    if len(set(found.values())) != 1:
        sys.exit("✘ Versiones distintas:\n" + "\n".join(f"  {v}  {k}" for k, v in found.items()))
    print(next(iter(found.values())))
    sys.exit(0)
if not re.fullmatch(r"\d+\.\d+\.\d+", arg):
    sys.exit("✘ Versión no válida (formato X.Y.Z)")
for rel, pat in files.items():
    p = root / rel
    p.write_text(re.sub(pat, lambda m: m.group(1) + arg + m.group(3), p.read_text(), count=1))
print(f"✔ Versión {arg} en {len(files)} archivos")
PY
