#!/usr/bin/env bash
# Genera una versión instalable (Fase 10) en dist/<versión>/:
#   AI-Study-Assistant_<v>_aarch64.dmg          para instalar
#   AI-Study-Assistant_<v>_aarch64.app.tar.gz   para el actualizador (+ .sig, firmado)
#   latest.json                                 lo que consulta «Buscar actualizaciones»
# No publica nada: para subirla a GitHub Releases, scripts/publish-release.sh.
#
# Firma de las actualizaciones: clave privada en ~/.tauri/ai-study-assistant.key (fuera del repo).
# Firma de la app: ad hoc (uso personal, sin Apple Developer ID; ARCHITECTURE §10).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="pquindec/StudentAI"
KEY="${TAURI_SIGNING_PRIVATE_KEY_PATH:-$HOME/.tauri/ai-study-assistant.key}"
export PATH="/opt/homebrew/opt/rustup/bin:$PATH"

VERSION="$("$ROOT/scripts/set-version.sh" --check)"
OUT="$ROOT/dist/$VERSION"
NAME="AI-Study-Assistant_${VERSION}_aarch64"
[ -f "$KEY" ] || { echo "✘ Falta la clave de firma: $KEY" >&2; exit 1; }

echo "→ Versión $VERSION"
"$ROOT/scripts/build-backend-runtime.sh"
if [ "${REBUILD_NATIVE:-0}" = 1 ] || [ ! -x "$ROOT/app/src-tauri/resources/bin/whisper-cli" ]; then
  "$ROOT/scripts/build-native-tools.sh"
fi

echo "→ Compilando la app (.app, .dmg y archivo de actualización firmado)"
(
  cd "$ROOT/app"
  TAURI_SIGNING_PRIVATE_KEY="$KEY" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
    npm run tauri build -- --config src-tauri/tauri.bundle.conf.json
)

BUNDLE="$ROOT/app/src-tauri/target/release/bundle"
rm -rf "$OUT" && mkdir -p "$OUT"
cp "$BUNDLE"/dmg/*.dmg "$OUT/$NAME.dmg"
cp "$BUNDLE/macos/AI Study Assistant.app.tar.gz" "$OUT/$NAME.app.tar.gz"
cp "$BUNDLE/macos/AI Study Assistant.app.tar.gz.sig" "$OUT/$NAME.app.tar.gz.sig"

# Notas: la sección de esta versión en CHANGELOG.md (si no hay, la de «Sin publicar»).
python3 - "$ROOT/CHANGELOG.md" "$VERSION" "$OUT" "$NAME" "$REPO" <<'PY'
import json, re, sys
from datetime import UTC, datetime
from pathlib import Path
changelog, version, out, name, repo = sys.argv[1:]
text = Path(changelog).read_text()
sections = re.split(r"\n(?=## )", text)
pick = next((s for s in sections if s.startswith(f"## [{version}]")), None) or next(
    (s for s in sections if s.startswith("## [Sin publicar]")), "")
notes = "\n".join(pick.splitlines()[1:]).strip()[:4000]
sig = Path(out, f"{name}.app.tar.gz.sig").read_text().strip()
manifest = {
    "version": version,
    "notes": notes,
    "pub_date": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "platforms": {
        "darwin-aarch64": {
            "signature": sig,
            "url": f"https://github.com/{repo}/releases/download/v{version}/{name}.app.tar.gz",
        }
    },
}
Path(out, "latest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
PY

echo "✔ Versión $VERSION lista en $OUT"
ls -lh "$OUT"
