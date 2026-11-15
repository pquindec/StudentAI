"""Asistente de configuración (Fase 10): qué falta en un Mac nuevo y descarga de modelos de Ollama.
Con un Ollama falso: nada se descarga de verdad."""

import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.llm.base import LLMCancelled, LLMError, RuntimeInfo
from app.services import llm, setup
from app.stt import models

H = dict[str, str]


class FakeOllama:
    def __init__(self) -> None:
        self.running = True
        self.installed: set[str] = set()
        self.pulled: list[str] = []
        self.fail: set[str] = set()
        self.gate = threading.Event()  # la descarga espera a que la prueba la deje terminar

    def info(self) -> RuntimeInfo:
        if not self.running:
            return RuntimeInfo(running=False)
        return RuntimeInfo(running=True, version="0.40.14", models=sorted(self.installed))

    def loaded(self) -> list[Any]:
        return []

    def pull(
        self, model: str, on_progress: Callable[[float], None], cancelled: Callable[[], bool]
    ) -> None:
        self.pulled.append(model)
        on_progress(0.25)
        while not self.gate.wait(0.02):
            if cancelled():
                raise LLMCancelled
        if model in self.fail:
            raise LLMError("pull_failed", f"Ollama no pudo descargar {model}")
        on_progress(1.0)
        self.installed.add(model)


@pytest.fixture
def ollama(monkeypatch: pytest.MonkeyPatch) -> FakeOllama:
    fake = FakeOllama()
    monkeypatch.setattr(llm, "provider", lambda: fake)
    return fake


def until(cond: Callable[[], bool], seconds: float = 10) -> None:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if cond():
            return
        time.sleep(0.02)
    raise AssertionError("no se cumplió a tiempo")


def get(client: TestClient, auth: H) -> dict[str, Any]:
    r = client.get("/api/v1/setup", headers=auth)
    assert r.status_code == 200, r.text
    return dict(r.json())


def model(state: dict[str, Any], name: str) -> dict[str, Any]:
    return next(m for m in state["models"] if m["name"] == name)


def test_setup_reports_what_is_missing_and_pulls_models(
    client: TestClient, auth: H, ollama: FakeOllama, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Mac nuevo: Ollama sin abrir, sin modelos.
    ollama.running = False
    s = get(client, auth)
    assert not s["ollama_running"] and not s["ready"] and not s["seen"]
    assert [m["name"] for m in s["models"] if m["required"]] == list(setup.REQUIRED)
    assert all(not m["installed"] for m in s["models"])

    ollama.running = True
    main = llm.DEFAULT_MODEL
    r = client.post(f"/api/v1/setup/models/{main}/pull", headers=auth)
    assert r.status_code == 202
    until(lambda: model(get(client, auth), main)["progress"] == 0.25)
    # Pedirla otra vez no duplica la descarga.
    client.post(f"/api/v1/setup/models/{main}/pull", headers=auth)
    ollama.gate.set()
    until(lambda: model(get(client, auth), main)["installed"])
    assert ollama.pulled == [main]
    assert model(get(client, auth), main)["progress"] is None

    # Solo modelos del catálogo: nunca un nombre arbitrario.
    assert client.post("/api/v1/setup/models/evil:latest/pull", headers=auth).status_code == 404

    # Un fallo se muestra y se puede reintentar.
    ollama.fail.add(setup.EMBED_MODEL)
    client.post(f"/api/v1/setup/models/{setup.EMBED_MODEL}/pull", headers=auth)
    until(lambda: model(get(client, auth), setup.EMBED_MODEL)["error"] is not None)
    assert "no pudo descargar" in model(get(client, auth), setup.EMBED_MODEL)["error"]
    ollama.fail.clear()
    client.post(f"/api/v1/setup/models/{setup.EMBED_MODEL}/pull", headers=auth)
    until(lambda: model(get(client, auth), setup.EMBED_MODEL)["installed"])
    assert model(get(client, auth), setup.EMBED_MODEL)["error"] is None

    # Lista: modelos, herramientas y modelo de transcripción.
    monkeypatch.setattr(setup.shutil, "which", lambda name: f"/bin/{name}")
    monkeypatch.setattr(models, "is_installed", lambda data_dir, m: True)
    s = get(client, auth)
    assert s["ffmpeg"] and s["whisper"] and s["stt_ready"] and s["ready"]
    monkeypatch.setattr(setup.shutil, "which", lambda name: None if name == "ffprobe" else name)
    assert not get(client, auth)["ffmpeg"]

    # Se recuerda que el asistente ya se mostró.
    assert client.post("/api/v1/setup/seen", headers=auth).json()["seen"] is True
    assert get(client, auth)["seen"]


def test_pull_streams_progress_from_ollama(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """El cliente real lee el flujo de /api/pull (JSON por línea) con un servidor falso."""
    import json
    from http.server import BaseHTTPRequestHandler, HTTPServer

    from app.llm.ollama import OllamaProvider

    lines = [
        {"status": "pulling manifest"},
        {"status": "pulling abc", "total": 200, "completed": 50},
        {"status": "pulling abc", "total": 200, "completed": 200},
        {"status": "success"},
    ]

    class H(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            assert body == {"model": "qwen3.5:9b", "stream": True}
            self.send_response(200)
            self.end_headers()
            for line in lines if body["model"] != "x" else [{"error": "boom"}]:
                self.wfile.write(json.dumps(line).encode() + b"\n")

        def log_message(self, *a: Any) -> None:
            return

    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        p = OllamaProvider(f"http://127.0.0.1:{srv.server_address[1]}")
        seen: list[float] = []
        p.pull("qwen3.5:9b", seen.append, lambda: False)
        assert seen == [0.25, 1.0, 1.0]
        lines[:] = [{"error": "manifest unknown"}]
        with pytest.raises(LLMError) as e:
            p.pull("qwen3.5:9b", seen.append, lambda: False)
        assert e.value.code == "pull_failed"
    finally:
        srv.shutdown()
