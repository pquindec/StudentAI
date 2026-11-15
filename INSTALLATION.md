# Instalación (desarrollo)

## Requisitos
| Herramienta | Instalación | Para qué |
|---|---|---|
| Homebrew | https://brew.sh | gestor de paquetes |
| Node ≥ 24 | `brew install node` | frontend |
| uv | `brew install uv` | Python 3.13 y dependencias del backend |
| Rust | `brew install rustup` + `rustup default stable` | Tauri |
| FFmpeg, whisper.cpp | `brew install ffmpeg whisper-cpp` | audio (Fase 3) |
| **Ollama (app oficial)** | `brew install --cask ollama-app` o ollama.com | LLM local (Fase 4) |

> ⚠️ **No uses `brew install ollama` (fórmula)**: la 0.40.14 de Homebrew no incluye `libollama_xgrammar.dylib` y devuelve `501 structured output is unavailable`, necesario para los exámenes.

`rustup` de Homebrew no se añade al PATH; añade a `~/.zshrc`:
```bash
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
```

## Puesta en marcha
```bash
cd backend && uv sync            # crea .venv con Python 3.13
cd ../app && npm install
npm run tauri dev                # primera compilación de Rust: ~1 min
```
La app usa el puerto **1420** para Vite en desarrollo.

## Modelos (cuando lleguen las fases 3–5)
```bash
ollama pull qwen3.5:9b && ollama pull qwen3.5:4b && ollama pull qwen3-embedding:0.6b
```
Los modelos de whisper se descargan desde la app (Grabaciones › Transcripción), solo cuando lo pides, y se verifican con SHA-256. Se guardan en `~/Library/Application Support/com.aistudyassistant.desktop/models/whisper/`.

La primera vez que grabes, macOS pedirá permiso para el micrófono (en desarrollo, para la Terminal que ejecuta `tauri dev`).

## Generar la versión instalable (Fase 10)
Requisitos extra para compilar: `brew install cmake` (whisper.cpp) y la clave de firma de las actualizaciones en `~/.tauri/ai-study-assistant.key` (se generó una vez con `npx tauri signer generate`; **guárdala en un lugar seguro**: sin ella no se pueden publicar más actualizaciones).

```bash
scripts/set-version.sh 1.0.0              # la misma versión en todos los manifiestos
scripts/build-release.sh                  # → dist/<versión>/ (.dmg, .app.tar.gz + .sig, latest.json)
uv run --no-project --with cryptography python3 scripts/smoke-bundle.py   # 20 comprobaciones
scripts/publish-release.sh                # solo cuando quieras: lo sube a GitHub Releases (público)
```
- `scripts/build-native-tools.sh` (lo llama `build-release.sh` la primera vez; `REBUILD_NATIVE=1` para forzarlo) compila FFmpeg LGPL y whisper.cpp y los deja en `app/src-tauri/resources/bin/`.
- La app va firmada *ad hoc* (uso personal, sin Apple Developer ID). Pesa ~223 MB instalada y el `.dmg` ~86 MB.

## Instalar en un Mac (también en uno limpio)
1. Abre el `.dmg` y arrastra **AI Study Assistant** a **Aplicaciones**.
2. Si el `.dmg` se descargó de internet (GitHub), macOS lo bloquea la primera vez porque no está notarizado: intenta abrir la app, ve a **Ajustes del Sistema › Privacidad y seguridad** y pulsa **Abrir igualmente**. Generada en tu propio Mac no hace falta.
3. La primera vez se abre el **asistente de configuración**: instala la app oficial de Ollama (botón «Descargar Ollama»), ábrela, y descarga desde el asistente los modelos de IA y el de transcripción. FFmpeg y whisper ya vienen dentro de la app.
4. Opcional: `brew install cloudflared` para compartir la sala en vivo por internet.

Las actualizaciones siguientes se instalan desde **Configuración › Buscar actualizaciones**.

**Prueba en un usuario de macOS nuevo** (criterio de aceptación de la Fase 10): Ajustes del Sistema › Usuarios y grupos › Añadir usuario; inicia sesión con él, instala desde el `.dmg` y recorre el asistente. Ese usuario no tiene Homebrew ni nada de desarrollo en su PATH.

## Desinstalar datos
Borra `~/Library/Application Support/com.aistudyassistant.desktop/` y `~/Library/Logs/com.aistudyassistant.desktop/`.
