#!/usr/bin/env bash
# Compila las herramientas nativas que se incluyen dentro del .app (Fase 10):
#   app/src-tauri/resources/bin/
#     ffmpeg, ffprobe   FFmpeg mínimo, LGPL (sin --enable-gpl): solo leer audio/vídeo y escribir WAV
#     whisper-cli       whisper.cpp (MIT), estático, con Metal embebido
#   app/src-tauri/resources/licenses/   textos de licencia que hay que distribuir con ellos
#
# El código fuente se descarga una vez (build/native/) y se verifica con el SHA-256 que fija
# Homebrew para la misma versión. Requisitos de compilación: Xcode CLT y cmake (Homebrew).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$ROOT/build/native"
OUT="$ROOT/app/src-tauri/resources/bin"
LIC="$ROOT/app/src-tauri/resources/licenses"
JOBS="$(sysctl -n hw.ncpu)"

FFMPEG_VERSION="9.0.2"
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz"
FFMPEG_SHA256="8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e"
WHISPER_VERSION="1.9.5"
WHISPER_URL="https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v$WHISPER_VERSION.tar.gz"
WHISPER_SHA256="ff1a9053feb509ff9d7729703355541ae9690073a6b1c40eb692c962e0dc1720"

# Mínimo que sigue funcionando en cualquier Mac con Apple Silicon (M1 en adelante).
export MACOSX_DEPLOYMENT_TARGET="14.0"

fetch() {  # url sha256 destino
  if [ ! -f "$3" ]; then
    echo "→ Descargando $(basename "$3")"
    curl -fL --retry 3 -o "$3.part" "$1"
    mv "$3.part" "$3"
  fi
  echo "$2  $3" | shasum -a 256 -c - >/dev/null || {
    echo "✘ SHA-256 incorrecto: $3" >&2
    rm -f "$3"
    exit 1
  }
}

command -v cmake >/dev/null || { echo "✘ Falta cmake: brew install cmake" >&2; exit 1; }
mkdir -p "$WORK" "$OUT" "$LIC"

# ── FFmpeg (LGPL-2.1+) ─────────────────────────────────────────────────────────────
fetch "$FFMPEG_URL" "$FFMPEG_SHA256" "$WORK/ffmpeg-$FFMPEG_VERSION.tar.xz"
SRC="$WORK/ffmpeg-$FFMPEG_VERSION"
rm -rf "$SRC" && tar -xf "$WORK/ffmpeg-$FFMPEG_VERSION.tar.xz" -C "$WORK"
echo "→ Compilando FFmpeg $FFMPEG_VERSION (LGPL, mínimo)"
(
  cd "$SRC"
  # --disable-autodetect: no enlaza nada de Homebrew ni bibliotecas externas (todo nativo).
  # Lo que usa la app (backend/app/pipelines/audio.py): ffprobe, y ffmpeg -vn → WAV 16 kHz.
  ./configure \
    --disable-gpl --disable-nonfree --disable-autodetect --disable-everything \
    --disable-doc --disable-ffplay --disable-network --disable-debug \
    --enable-static --disable-shared \
    --enable-ffmpeg --enable-ffprobe \
    --enable-swresample \
    --enable-protocol=file,pipe \
    --enable-demuxer=mov,matroska,ogg,mp3,aac,wav,w64,flac,aiff,caf,avi,asf,amr,ac3,eac3 \
    --enable-decoder=aac,aac_latm,mp3,mp3float,mp2,mp2float,opus,vorbis,flac,alac \
    --enable-decoder=ac3,eac3,wmav1,wmav2,amrnb,amrwb,pcm_s16le,pcm_s16be,pcm_s24le \
    --enable-decoder=pcm_s24be,pcm_s32le,pcm_f32le,pcm_f32be,pcm_u8,pcm_alaw,pcm_mulaw \
    --enable-parser=aac,aac_latm,mpegaudio,opus,vorbis,flac,ac3 \
    --enable-muxer=wav --enable-encoder=pcm_s16le \
    --enable-filter=aresample,aformat,anull,abuffer,abuffersink,null,format,buffer,buffersink \
    >/dev/null
  make -j"$JOBS" >/dev/null
  install -m 755 ffmpeg ffprobe "$OUT/"
  cp COPYING.LGPLv2.1 "$LIC/FFmpeg-LGPL-2.1.txt"
)
# Comprobación: la licencia del binario debe ser LGPL (nunca GPL).
LICENSE_LINE="$("$OUT/ffmpeg" -hide_banner -L | head -3 | tr '\n' ' ')"
case "$LICENSE_LINE" in
  *"Lesser General Public"*) echo "  licencia: LGPL ✓" ;;
  *) echo "✘ FFmpeg no es LGPL: $LICENSE_LINE" >&2; exit 1 ;;
esac

# ── whisper.cpp (MIT) ────────────────────────────────────────────────────────────
fetch "$WHISPER_URL" "$WHISPER_SHA256" "$WORK/whisper.cpp-$WHISPER_VERSION.tar.gz"
SRC="$WORK/whisper.cpp-$WHISPER_VERSION"
rm -rf "$SRC" && tar -xzf "$WORK/whisper.cpp-$WHISPER_VERSION.tar.gz" -C "$WORK"
echo "→ Compilando whisper.cpp $WHISPER_VERSION (estático, Metal)"
cmake -S "$SRC" -B "$SRC/build" -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_SHARED_LIBS=OFF -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON \
  -DGGML_NATIVE=OFF -DGGML_BLAS=ON -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
  -DWHISPER_SDL2=OFF -DWHISPER_CURL=OFF -DCMAKE_OSX_ARCHITECTURES=arm64 >/dev/null
cmake --build "$SRC/build" -j"$JOBS" --target whisper-cli >/dev/null
install -m 755 "$SRC/build/bin/whisper-cli" "$OUT/"
cp "$SRC/LICENSE" "$LIC/whisper.cpp-MIT.txt"

# Ninguna dependencia fuera del sistema (nada de /opt/homebrew ni rutas de compilación).
for b in "$OUT"/*; do
  if otool -L "$b" | tail -n +2 | grep -vqE "^\s+(/usr/lib/|/System/Library/)"; then
    echo "✘ $(basename "$b") enlaza bibliotecas que no son del sistema:" >&2
    otool -L "$b" >&2
    exit 1
  fi
done

cat > "$LIC/README.txt" <<EOF
Herramientas incluidas en AI Study Assistant (se ejecutan como procesos aparte):

- FFmpeg $FFMPEG_VERSION — LGPL 2.1 o posterior (FFmpeg-LGPL-2.1.txt). Compilado sin componentes
  GPL ni nonfree. Código fuente: $FFMPEG_URL
  Opciones de compilación: scripts/build-native-tools.sh en el repositorio de la app.
- whisper.cpp $WHISPER_VERSION — MIT (whisper.cpp-MIT.txt). Código fuente: $WHISPER_URL
EOF

echo "✔ Herramientas listas en $OUT: $(du -sh "$OUT" | cut -f1)"
ls -l "$OUT"
