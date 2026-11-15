#!/usr/bin/env bash
# Publica en GitHub Releases la versión generada con scripts/build-release.sh. El repositorio es
# PÚBLICO: cualquiera podrá descargar el .dmg. Ejecutar solo cuando el autor lo decida.
#   scripts/publish-release.sh            versión actual (scripts/set-version.sh --check)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="pquindec/StudentAI"
VERSION="$("$ROOT/scripts/set-version.sh" --check)"
OUT="$ROOT/dist/$VERSION"
NAME="AI-Study-Assistant_${VERSION}_aarch64"

for f in "$NAME.dmg" "$NAME.app.tar.gz" "$NAME.app.tar.gz.sig" latest.json; do
  [ -f "$OUT/$f" ] || { echo "✘ Falta $OUT/$f (ejecuta scripts/build-release.sh)" >&2; exit 1; }
done
python3 -c "import json,sys; assert json.load(open(sys.argv[1]))['version']==sys.argv[2]" \
  "$OUT/latest.json" "$VERSION" || { echo "✘ latest.json no es de la versión $VERSION" >&2; exit 1; }
[ -z "$(git -C "$ROOT" status --porcelain)" ] || { echo "✘ Hay cambios sin commit" >&2; exit 1; }

NOTES="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['notes'])" "$OUT/latest.json")"
gh release create "v$VERSION" --repo "$REPO" --target "$(git -C "$ROOT" rev-parse HEAD)" \
  --title "AI Study Assistant $VERSION" --notes "$NOTES" \
  "$OUT/$NAME.dmg" "$OUT/$NAME.app.tar.gz" "$OUT/$NAME.app.tar.gz.sig" "$OUT/latest.json"
echo "✔ Publicada v$VERSION: https://github.com/$REPO/releases/tag/v$VERSION"
