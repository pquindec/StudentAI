"""Prueba de humo de la versión empaquetada (Fase 10), como en un Mac limpio y sin tocar tus datos.

    python3 scripts/smoke-bundle.py            # la versión de scripts/set-version.sh --check

1. La firma ad hoc del .app es válida y las herramientas incluidas solo enlazan bibliotecas del
   sistema.
2. El backend del .app arranca con una carpeta de datos temporal y SIN Homebrew en el PATH (lo
   mismo que hace la app: backend.rs), responde por su Unix socket y encuentra FFmpeg y whisper
   dentro del .app.
3. FFmpeg (LGPL) y whisper.cpp del .app convierten y transcriben un audio de prueba.
4. La actualización (.app.tar.gz) está firmada con la clave cuya parte pública lleva la app
   (minisign, Ed25519): lo mismo que comprueba el actualizador antes de instalar.
5. El .dmg se monta y contiene la app.
"""

import base64
import hashlib
import http.client
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "app/src-tauri/target/release/bundle/macos/AI Study Assistant.app"
RES = APP / "Contents/Resources"
CLEAN_PATH = f"{RES / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin"  # sin /opt/homebrew
OK: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    if not cond:
        sys.exit(f"✘ {name} {detail}")
    OK.append(name)
    print(f"✔ {name}")


def run(*cmd: str | Path, **kw: object) -> subprocess.CompletedProcess[str]:
    return subprocess.run([str(c) for c in cmd], capture_output=True, text=True, **kw)  # type: ignore[call-overload]


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path: str) -> None:
        super().__init__("localhost", timeout=10)
        self.path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(self.path)


def api(sock: str, token: str, path: str) -> tuple[int, dict]:
    c = UnixHTTP(sock)
    c.request("GET", path, headers={"Authorization": f"Bearer {token}"})
    r = c.getresponse()
    return r.status, json.loads(r.read() or b"{}")


def signature_ok(artifact: Path, sig_b64: str, pub_b64: str) -> bool:
    """Verificación minisign (Ed25519, firma de BLAKE2b-512 del archivo «ED»), como el plugin."""
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    pub_lines = base64.b64decode(pub_b64).decode().splitlines()
    pub = base64.b64decode(pub_lines[1])  # «Ed» + id (8) + clave (32)
    sig_lines = base64.b64decode(sig_b64).decode().splitlines()
    sig = base64.b64decode(sig_lines[1])  # «ED» + id (8) + firma (64)
    trusted = sig_lines[2].removeprefix("trusted comment: ").encode()
    global_sig = base64.b64decode(sig_lines[3])
    if sig[:2] != b"ED" or sig[2:10] != pub[2:10]:
        return False
    key = Ed25519PublicKey.from_public_bytes(pub[10:42])
    digest = hashlib.blake2b(artifact.read_bytes(), digest_size=64).digest()
    try:
        key.verify(sig[10:74], digest)
        key.verify(global_sig, sig[10:74] + trusted)
    except Exception:
        return False
    return True


def main() -> None:
    version = run(ROOT / "scripts/set-version.sh", "--check").stdout.strip()
    dist = ROOT / "dist" / version
    name = f"AI-Study-Assistant_{version}_aarch64"
    check("existe el .app", APP.is_dir(), str(APP))

    # 1. Firma y bibliotecas
    check("firma ad hoc válida", run("codesign", "--verify", "--deep", "--strict", APP).returncode == 0)
    ents = run("codesign", "-d", "--entitlements", "-", "--xml", APP).stdout
    check("permiso de micrófono en la firma (runtime reforzado)",
          "com.apple.security.device.audio-input" in ents)
    info = run("plutil", "-extract", "NSMicrophoneUsageDescription", "raw", APP / "Contents/Info.plist")
    check("texto del permiso de micrófono", info.returncode == 0 and info.stdout.strip() != "")
    for tool in ("ffmpeg", "ffprobe", "whisper-cli"):
        libs = run("otool", "-L", RES / "bin" / tool).stdout.splitlines()[1:]
        foreign = [x for x in libs if not x.strip().startswith(("/usr/lib/", "/System/Library/"))]
        check(f"{tool}: solo bibliotecas del sistema", not foreign, str(foreign))
    lic = run(RES / "bin/ffmpeg", "-hide_banner", "-L").stdout
    check("FFmpeg con licencia LGPL", "Lesser General Public" in lic)

    # 2. Backend del .app como en un Mac limpio
    with tempfile.TemporaryDirectory(prefix="smoke-") as tmp:
        data = Path(tmp) / "data"
        sock = str(Path(tmp) / "b.sock")
        token = secrets.token_hex(32)
        env = {"PATH": CLEAN_PATH, "HOME": tmp, "LANG": "es_ES.UTF-8"}
        proc = subprocess.Popen(
            [str(RES / "backend-runtime/python/bin/python3"), "-I",
             str(RES / "backend-runtime/launch.py"), "--data-dir", str(data), "--socket", sock],
            cwd=RES / "backend-runtime", env=env, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        assert proc.stdin
        proc.stdin.write(token + "\n")
        proc.stdin.flush()
        try:
            for _ in range(200):
                if os.path.exists(sock):
                    try:
                        status, health = api(sock, token, "/api/v1/health")
                        break
                    except OSError:
                        pass
                if proc.poll() is not None:
                    sys.exit("✘ el backend se cerró:\n" + (proc.stdout.read() if proc.stdout else ""))
                time.sleep(0.1)
            else:
                sys.exit("✘ el backend no respondió")
            check("backend del .app responde", status == 200, str(health))
            check("versión del backend", health.get("version") == version, str(health))
            status, setup = api(sock, token, "/api/v1/setup")
            check("asistente: FFmpeg y whisper del .app, sin Homebrew",
                  status == 200 and setup["ffmpeg"] and setup["whisper"], str(setup))
            check("sin token: 401", api(sock, "x" * 64, "/api/v1/setup")[0] == 401)
            check("socket privado (0600)", oct(os.stat(sock).st_mode & 0o777) == "0o600")
        finally:
            proc.stdin.close()  # el backend sale al cerrarse stdin, como con la app
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
        check("el backend sale al cerrar la app", proc.returncode == 0, f"código {proc.returncode}")

        # 3. Convertir y transcribir con las herramientas del .app
        sample = ROOT / "bench/corpus/es_clean.aiff"
        model = ROOT / "bench/.models/ggml-large-v3-turbo-q5_0.bin"
        if sample.exists() and model.exists():
            wav = Path(tmp) / "a.wav"
            r = run(RES / "bin/ffmpeg", "-nostdin", "-v", "error", "-t", "20", "-i", sample,
                    "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav, env=env)
            check("FFmpeg del .app convierte a WAV 16 kHz", r.returncode == 0 and wav.exists(), r.stderr)
            r = run(RES / "bin/whisper-cli", "-m", model, "-f", wav, "-l", "es", "-nt", "-np", env=env)
            check("whisper del .app transcribe", "arquitectura" in r.stdout.lower(), r.stdout[:200])
        else:
            print("· sin audio o modelo de prueba (bench/): se omite la transcripción")

    # 4. Firma de la actualización
    conf = json.loads((ROOT / "app/src-tauri/tauri.conf.json").read_text())
    pub = conf["plugins"]["updater"]["pubkey"]
    manifest = json.loads((dist / "latest.json").read_text())
    entry = manifest["platforms"]["darwin-aarch64"]
    artifact = dist / f"{name}.app.tar.gz"
    check("latest.json de esta versión", manifest["version"] == version)
    check("URL de la actualización", entry["url"].endswith(f"/v{version}/{name}.app.tar.gz"))
    check("actualización firmada con la clave de la app", signature_ok(artifact, entry["signature"], pub))
    tampered = Path(tempfile.mkdtemp()) / "x.tar.gz"
    tampered.write_bytes(artifact.read_bytes() + b"x")
    check("una actualización alterada se rechaza", not signature_ok(tampered, entry["signature"], pub))
    shutil.rmtree(tampered.parent)

    # 5. El .dmg
    mnt = Path(tempfile.mkdtemp(prefix="dmg-"))
    r = run("hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mnt, dist / f"{name}.dmg")
    try:
        check("el .dmg se monta", r.returncode == 0, r.stderr)
        check("el .dmg contiene la app y el acceso a Aplicaciones",
              (mnt / "AI Study Assistant.app").is_dir() and (mnt / "Applications").exists())
    finally:
        run("hdiutil", "detach", mnt, "-quiet")
        mnt.rmdir() if mnt.exists() and not any(mnt.iterdir()) else None

    print(f"\n✔ {len(OK)} comprobaciones correctas (versión {version})")


if __name__ == "__main__":
    main()
