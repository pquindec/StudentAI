"""Asistente de configuración (Fase 10): lo que falta para que la app funcione en un Mac nuevo.

Comprueba Ollama (la app oficial, instalada por el usuario), los modelos de Ollama, FFmpeg y
whisper.cpp (incluidos en la app empaquetada) y el modelo de transcripción. Las descargas solo
empiezan cuando el usuario las pide.
"""

import shutil
import sqlite3
from pathlib import Path
from typing import Any

from app.jobs import queue
from app.rag.index import EMBED_MODEL
from app.services import llm, transcription
from app.services import settings as prefs

# Modelos de Ollama que puede descargar el asistente (nunca un nombre arbitrario).
OLLAMA_MODELS: dict[str, str] = {
    llm.DEFAULT_MODEL: "main",  # apuntes, exámenes, asistente
    EMBED_MODEL: "embed",  # búsqueda en tus fuentes
    llm.LIGHT_MODEL: "light",  # opcional: con poca memoria
}
REQUIRED = (llm.DEFAULT_MODEL, EMBED_MODEL)
SEEN_KEY = "setup.seen"


def _pull_job(db: sqlite3.Connection, name: str) -> dict[str, Any] | None:
    """El último intento de descarga de ese modelo (en curso, o fallido para mostrar el error)."""
    row = db.execute(
        "SELECT id, status, progress, error_message FROM jobs WHERE type = 'pull_model'"
        " AND json_extract(payload_json, '$.model') = ? ORDER BY created_at DESC LIMIT 1",
        (name,),
    ).fetchone()
    return dict(row) if row else None


def status(db: sqlite3.Connection, data_dir: Path) -> dict[str, Any]:
    info = llm.provider().info()
    models = []
    for name, purpose in OLLAMA_MODELS.items():
        installed = info.running and name in info.models
        job = None if installed else _pull_job(db, name)
        active = job is not None and job["status"] in ("queued", "running")
        models.append(
            {
                "name": name,
                "purpose": purpose,
                "required": name in REQUIRED,
                "installed": installed,
                "progress": float(job["progress"]) if job and active else None,
                "error": job["error_message"] if job and job["status"] == "failed" else None,
            }
        )
    tools = {
        "ffmpeg": shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None,
        "whisper": shutil.which("whisper-cli") is not None,
    }
    stt_ready = transcription.ready(db, data_dir)
    stt_job = db.execute(
        "SELECT progress FROM jobs WHERE type = 'download_model'"
        " AND status IN ('queued', 'running') AND json_extract(payload_json, '$.model') = ?",
        (transcription.chosen_model(db),),
    ).fetchone()
    ready = (
        info.running
        and all(m["installed"] for m in models if m["required"])
        and all(tools.values())
        and stt_ready
    )
    return {
        "ollama_running": info.running,
        "ollama_version": info.version,
        "models": models,
        "ffmpeg": tools["ffmpeg"],
        "whisper": tools["whisper"],
        "stt_ready": stt_ready,
        "stt_model": transcription.chosen_model(db),
        "stt_progress": float(stt_job[0]) if stt_job else None,
        "ready": ready,
        "seen": bool(prefs.get(db, SEEN_KEY, False)),
    }


def pull(db: sqlite3.Connection, name: str) -> None:
    job = _pull_job(db, name)
    if job is None or job["status"] not in ("queued", "running"):
        queue.enqueue(db, "pull_model", "io", None, {"model": name})
