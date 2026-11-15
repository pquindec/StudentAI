"""Asistente de configuración: qué falta en este Mac y descarga de los modelos de Ollama."""

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.api.deps import AppSettings, Db
from app.core.errors import not_found
from app.db.connection import tx
from app.services import settings as prefs
from app.services import setup

router = APIRouter(prefix="/setup", tags=["setup"])


class SetupModelOut(BaseModel):
    name: str
    purpose: Literal["main", "embed", "light"]
    required: bool
    installed: bool
    progress: float | None  # descarga en curso (0 a 1)
    error: str | None  # el último intento falló


class SetupOut(BaseModel):
    ollama_running: bool
    ollama_version: str | None
    models: list[SetupModelOut]
    ffmpeg: bool
    whisper: bool
    stt_ready: bool  # modelo de transcripción descargado
    stt_model: str
    stt_progress: float | None  # descarga del modelo de transcripción en curso
    ready: bool  # todo lo necesario está listo
    seen: bool  # el asistente ya se mostró al menos una vez


@router.get("", response_model=SetupOut)
def status(db: Db, settings: AppSettings) -> SetupOut:
    return SetupOut.model_validate(setup.status(db, settings.data_dir))


@router.post("/models/{name}/pull", response_model=SetupOut, status_code=202)
def pull(name: str, request: Request, db: Db, settings: AppSettings) -> SetupOut:
    """Descarga pedida por el usuario: la hace Ollama desde su registro."""
    if name not in setup.OLLAMA_MODELS:
        raise not_found("Modelo")
    with tx(db):
        setup.pull(db, name)
    request.app.state.scheduler.wake()
    return status(db, settings)


@router.post("/seen", response_model=SetupOut)
def seen(db: Db, settings: AppSettings) -> SetupOut:
    with tx(db):
        prefs.put(db, setup.SEEN_KEY, True)
    return status(db, settings)
