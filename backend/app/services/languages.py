"""Módulo de idiomas (Fase 11): conversaciones con el tutor local, transcripción de clips de voz y
tarjetas de tus errores con FSRS. Separado de las asignaturas; todo filtra por `owner_id`.

El tutor responde en la misma petición (no es un trabajo en cola): corrección y respuesta son dos
llamadas en paralelo de unos 2-6 s en local (BENCHMARKS §11). Nunca se envía nada a la nube.
"""

import dataclasses
import json
import logging
import re
import sqlite3
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

from app.core.errors import AppError, bad_request, conflict, not_found
from app.db.connection import tx
from app.generation import tutor
from app.llm.base import ChatRequest, LLMError, Message
from app.pipelines import audio
from app.resources.manager import ResourceManager
from app.services import documents as docs_svc
from app.services import flashcards as fc
from app.services import llm as llm_svc
from app.services import transcription
from app.srs.base import CardState, Rating, Scheduler
from app.stt import models
from app.stt.whisper_cpp import SttError, transcribe_wav, wav_duration_ms

log = logging.getLogger(__name__)

LANGUAGE = "en"
CLIP_RE = re.compile(r"^clip-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.wav$")
MAX_CLIP_MS = 65_000  # la app corta la grabación a los 60 s
MAX_CLIP_BYTES = 16 * 1024 * 1024


# ------------------------------------------------------------------ conversaciones
def create_session(db: sqlite3.Connection, user: str, level: str, topic: str, title: str) -> str:
    sid = str(uuid.uuid4())
    with tx(db):
        db.execute(
            "INSERT INTO language_sessions(id, owner_id, language, level, topic, title)"
            " VALUES (?,?,?,?,?,?)",
            (sid, user, LANGUAGE, level, topic, title),
        )
        _add_turn(db, sid, "tutor", tutor.OPENINGS[topic])
    return sid


def get_session(db: sqlite3.Connection, user: str, session_id: str) -> dict[str, Any]:
    row = db.execute(
        "SELECT * FROM language_sessions WHERE id = ? AND owner_id = ?", (session_id, user)
    ).fetchone()
    if row is None:
        raise not_found("Conversación")
    return dict(row)


def list_sessions(db: sqlite3.Connection, user: str) -> list[dict[str, Any]]:
    rows = db.execute(
        """SELECT s.*,
                  (SELECT COUNT(*) FROM language_turns t
                    WHERE t.session_id = s.id AND t.role = 'user') AS messages,
                  (SELECT COALESCE(SUM(json_array_length(t.corrections_json)), 0)
                     FROM language_turns t WHERE t.session_id = s.id) AS corrections,
                  (SELECT t.text FROM language_turns t WHERE t.session_id = s.id
                    AND t.role = 'user' ORDER BY t.position LIMIT 1) AS preview
           FROM language_sessions s WHERE s.owner_id = ? ORDER BY s.updated_at DESC""",
        (user,),
    )
    return [dict(r) for r in rows]


def turns(db: sqlite3.Connection, session_id: str) -> list[dict[str, Any]]:
    rows = db.execute(
        "SELECT * FROM language_turns WHERE session_id = ? ORDER BY position", (session_id,)
    )
    out = []
    for r in rows:
        d = dict(r)
        d["corrections"] = json.loads(d.pop("corrections_json") or "[]")
        out.append(d)
    return out


def _add_turn(
    db: sqlite3.Connection,
    session_id: str,
    role: str,
    text: str,
    fb: tutor.Feedback | None = None,
    model: str | None = None,
) -> str:
    tid = str(uuid.uuid4())
    pos = db.execute(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM language_turns WHERE session_id = ?",
        (session_id,),
    ).fetchone()[0]
    db.execute(
        "INSERT INTO language_turns(id, session_id, position, role, text, corrected, natural,"
        " corrections_json, model) VALUES (?,?,?,?,?,?,?,?,?)",
        (tid, session_id, pos, role, text,
         fb.corrected if fb else None, fb.natural if fb else None,
         json.dumps([c.to_json() for c in fb.corrections] if fb else [], ensure_ascii=False),
         model),
    )  # fmt: skip
    return tid


def _llm_busy_with_stt(db: sqlite3.Connection) -> bool:
    return (
        db.execute(
            "SELECT 1 FROM jobs WHERE status = 'running' AND resource_class = 'stt' LIMIT 1"
        ).fetchone()
        is not None
    )


def _unavailable(e: LLMError) -> AppError:
    return AppError(409, e.code, e.message)


def send(db: sqlite3.Connection, user: str, session: dict[str, Any], text: str) -> list[str]:
    """Corrige el mensaje y añade la respuesta del tutor. Devuelve los ids de los dos turnos."""
    if session["ended_at"]:
        raise conflict("session_ended", "Esta conversación ya terminó: empieza una nueva")
    if _llm_busy_with_stt(db):
        raise conflict(
            "busy", "Hay una transcripción de clase en marcha. Espera a que termine e inténtalo."
        )
    history = [(t["role"], t["text"]) for t in turns(db, session["id"])]
    prov = llm_svc.provider()
    try:
        info = prov.info()
        if not info.running:
            raise LLMError("llm_unavailable", "Ollama no está en marcha. Abre la app de Ollama.")
        rm = ResourceManager(prov)
        choice = rm.acquire(
            llm_svc.chosen_model(db),
            llm_svc.light_model(db),
            info.models,
            report=lambda _m: None,
            cancelled=lambda: False,
        )
        keep = llm_svc.keep_alive(db)
        level = session["level"]

        def ask(messages: list[Message], schema: dict[str, Any], tokens: int, parse: Any) -> Any:
            req = ChatRequest(
                model=choice.model, messages=messages, schema=schema, max_tokens=tokens,
                temperature=0.1, keep_alive=keep,
            )  # fmt: skip
            for attempt in (1, 2):
                try:
                    res = prov.chat(req)
                    return parse(res.text), res
                except LLMError as e:
                    # Salida no válida o cortada (el modelo a veces se atasca dentro de una
                    # cadena JSON): un reintento con otra temperatura para no repetir el atasco.
                    if attempt == 2 or e.code not in ("bad_output", "llm_truncated"):
                        raise
                    req = dataclasses.replace(req, temperature=0.5)
            raise AssertionError  # inalcanzable

        # Corrección (solo el mensaje) y respuesta (con la conversación) a la vez.
        with ThreadPoolExecutor(max_workers=2) as pool:
            fut_fix = pool.submit(
                ask, tutor.correction_messages(level, session["topic"], text), tutor.CORRECT_SCHEMA,
                tutor.CORRECT_TOKENS, lambda raw: tutor.parse_correction(raw, text),
            )  # fmt: skip
            fut_reply = pool.submit(
                ask, tutor.reply_messages(level, session["topic"], history, text),
                tutor.REPLY_SCHEMA, tutor.REPLY_TOKENS, tutor.parse_reply,
            )  # fmt: skip
            fb, res_fix = fut_fix.result()
            reply, res_reply = fut_reply.result()
        loaded = rm.after_call(choice.model)
    except LLMError as e:
        raise _unavailable(e) from e
    with tx(db):
        for label, res in (("language:correct", res_fix), ("language:reply", res_reply)):
            docs_svc.record_run(
                db, None, choice.model, label, res.input_tokens, res.output_tokens,
                res.duration_ms, loaded,
            )  # fmt: skip
        uid = _add_turn(db, session["id"], "user", text, fb, choice.model)
        # El tutor menciona primero cómo se dice de forma nativa y luego sigue la conversación.
        said = tutor.recast(text, fb)
        rid = _add_turn(
            db, session["id"], "tutor", f"{said} {reply}" if said else reply, model=choice.model
        )
        db.execute(
            "UPDATE language_sessions SET updated_at = now_iso() WHERE id = ?", (session["id"],)
        )
    return [uid, rid]


def get_turn(db: sqlite3.Connection, user: str, turn_id: str) -> dict[str, Any]:
    row = db.execute(
        "SELECT t.* FROM language_turns t JOIN language_sessions s ON s.id = t.session_id"
        " WHERE t.id = ? AND s.owner_id = ?",
        (turn_id, user),
    ).fetchone()
    if row is None:
        raise not_found("Mensaje")
    return dict(row)


def dismiss(db: sqlite3.Connection, turn: dict[str, Any], index: int, dismissed: bool) -> None:
    """Marca una corrección como no aplicable («no era un error»): no irá a las tarjetas."""
    items = json.loads(turn["corrections_json"] or "[]")
    if not 0 <= index < len(items):
        raise not_found("Corrección")
    items[index]["dismissed"] = dismissed
    db.execute(
        "UPDATE language_turns SET corrections_json = ? WHERE id = ?",
        (json.dumps(items, ensure_ascii=False), turn["id"]),
    )


def finish(db: sqlite3.Connection, session: dict[str, Any]) -> None:
    if not session["ended_at"]:
        db.execute(
            "UPDATE language_sessions SET ended_at = now_iso(), updated_at = now_iso()"
            " WHERE id = ?",
            (session["id"],),
        )


def summary(all_turns: list[dict[str, Any]]) -> dict[str, Any]:
    """Resumen sin IA: mensajes, errores por tipo y mensajes con algo que repasar."""
    mine = [t for t in all_turns if t["role"] == "user"]
    by_kind: dict[str, int] = {}
    with_errors = []
    for t in mine:
        active = [c for c in t["corrections"] if not c.get("dismissed")]
        for c in active:
            by_kind[c["kind"]] = by_kind.get(c["kind"], 0) + 1
        if active or (t["corrected"] and _changed(t["text"], t["corrected"])):
            with_errors.append(t["id"])
    return {
        "messages": len(mine),
        "words": sum(len(t["text"].split()) for t in mine),
        "corrections": sum(by_kind.values()),
        "by_kind": by_kind,
        "turns_with_errors": with_errors,
    }


def _changed(a: str, b: str) -> bool:
    return tutor._norm(a) != tutor._norm(b)


# ------------------------------------------------------------------ tarjetas
def _back(turn: dict[str, Any], corrections: list[dict[str, Any]]) -> str:
    lines = [turn["corrected"] or turn["text"]]
    if turn["natural"] and _changed(turn["natural"], turn["corrected"] or ""):
        lines.append(f"≈ {turn['natural']}")
    lines += [f"• {c['original']} → {c['corrected']}: {c['explanation']}" for c in corrections]
    return "\n".join(lines)[:4000]


def make_cards(
    db: sqlite3.Connection, user: str, session: dict[str, Any], turn_ids: list[str] | None
) -> tuple[int, int]:
    """Una tarjeta por mensaje con errores: delante tu frase, detrás la corregida y por qué.
    `turn_ids` vacío o None: todos los mensajes con errores. Devuelve (creadas, ya existentes)."""
    created = skipped = 0
    wanted = set(turn_ids or [])
    with tx(db):
        for t in turns(db, session["id"]):
            if t["role"] != "user" or (wanted and t["id"] not in wanted):
                continue
            active = [c for c in t["corrections"] if not c.get("dismissed")]
            if not active and not (t["corrected"] and _changed(t["text"], t["corrected"])):
                continue
            cid = str(uuid.uuid4())
            cur = db.execute(
                "INSERT OR IGNORE INTO language_cards(id, owner_id, language, front, back, turn_id)"
                " VALUES (?,?,?,?,?,?)",
                (cid, user, session["language"], t["text"], _back(t, active), t["id"]),
            )
            if cur.rowcount == 0:
                skipped += 1
                continue
            db.execute(
                "INSERT INTO language_card_states(card_id, due_at) VALUES (?, now_iso())", (cid,)
            )
            created += 1
    return created, skipped


_CARD_SQL = """SELECT f.*, c.state, c.step, c.stability, c.difficulty, c.due_at,
       c.last_review_at, c.reps, c.lapses
FROM language_cards f JOIN language_card_states c ON c.card_id = f.id"""


def get_card(db: sqlite3.Connection, user: str, card_id: str) -> dict[str, Any]:
    row = db.execute(f"{_CARD_SQL} WHERE f.id = ? AND f.owner_id = ?", (card_id, user)).fetchone()
    if row is None:
        raise not_found("Tarjeta")
    return dict(row)


def list_cards(db: sqlite3.Connection, user: str) -> list[dict[str, Any]]:
    rows = db.execute(f"{_CARD_SQL} WHERE f.owner_id = ? ORDER BY f.created_at DESC", (user,))
    return [dict(r) for r in rows]


def update_card(db: sqlite3.Connection, card: dict[str, Any], suspended: bool) -> None:
    db.execute("UPDATE language_cards SET suspended = ? WHERE id = ?", (int(suspended), card["id"]))


def study_queue(db: sqlite3.Connection, user: str, now: datetime) -> dict[str, Any]:
    """Misma cola que las flashcards: aprendizaje que toca, repasos vencidos y nuevas (límite
    diario compartido con la preferencia de tarjetas nuevas por día)."""
    base = f"{_CARD_SQL} WHERE f.owner_id = ? AND f.suspended = 0"
    t = fc.iso(now)
    learning = db.execute(
        f"{base} AND c.state IN ('learning', 'relearning') AND c.due_at <= ? ORDER BY c.due_at",
        (user, t),
    ).fetchall()
    review = db.execute(
        f"{base} AND c.state = 'review' AND c.due_at <= ? ORDER BY c.due_at", (user, t)
    ).fetchall()
    seen = db.execute(
        "SELECT COUNT(*) FROM language_card_reviews r JOIN language_cards f ON f.id = r.card_id"
        " WHERE f.owner_id = ? AND r.state_before = 'new' AND r.reviewed_at >= ?",
        (user, fc.iso(fc.day_start(now))),
    ).fetchone()[0]
    new_left = max(0, fc.new_per_day(db) - int(seen))
    new = db.execute(
        f"{base} AND c.state = 'new' ORDER BY f.created_at LIMIT ?", (user, new_left)
    ).fetchall()
    order = [*learning, *review, *new]
    ahead = False
    if not order:
        order = db.execute(
            f"{base} AND c.state IN ('learning', 'relearning') AND c.due_at <= ?"
            " ORDER BY c.due_at LIMIT 1",
            (user, fc.iso(now + fc.LEARN_AHEAD)),
        ).fetchall()
        ahead = bool(order)
    nxt = db.execute(
        "SELECT MIN(c.due_at) FROM language_cards f"
        " JOIN language_card_states c ON c.card_id = f.id"
        " WHERE f.owner_id = ? AND f.suspended = 0 AND c.state != 'new' AND c.due_at > ?",
        (user, t),
    ).fetchone()[0]
    return {
        "card": dict(order[0]) if order else None,
        "learning": len(learning) + (1 if ahead else 0),
        "review": len(review),
        "new": len(new),
        "next_due_at": nxt,
    }


def review(
    db: sqlite3.Connection,
    card: dict[str, Any],
    rating: Rating,
    duration_ms: int,
    now: datetime,
    scheduler: Scheduler,
) -> CardState:
    if card["suspended"]:
        raise conflict("suspended", "Esta tarjeta está suspendida")
    before = fc.state_of(card)
    after = scheduler.review(before, rating, now)
    elapsed = (now - before.last_review).total_seconds() / 86400 if before.last_review else None
    with tx(db):
        db.execute(
            "UPDATE language_card_states SET state = ?, step = ?, stability = ?, difficulty = ?,"
            " due_at = ?, last_review_at = ?, reps = ?, lapses = ? WHERE card_id = ?",
            (after.state, after.step, after.stability, after.difficulty, fc.iso(after.due),
             fc.iso(now), after.reps, after.lapses, card["id"]),
        )  # fmt: skip
        db.execute(
            "INSERT INTO language_card_reviews(card_id, rating, reviewed_at, duration_ms,"
            " state_before, elapsed_days, scheduled_days) VALUES (?,?,?,?,?,?,?)",
            (card["id"], rating, fc.iso(now), max(0, min(duration_ms, fc.MAX_REVIEW_MS)),
             before.state, elapsed, (after.due - now).total_seconds() / 86400),
        )  # fmt: skip
    return after


# ------------------------------------------------------------------ voz → texto
def practice_dir(data_dir: Path) -> Path:
    return data_dir / "practice"


def transcribe_clip(db: sqlite3.Connection, data_dir: Path, clip: str) -> str:
    """Transcribe en inglés un clip corto grabado por la app y lo borra (siempre)."""
    if not CLIP_RE.fullmatch(clip):
        raise bad_request("invalid_clip", "Grabación no válida")
    src = practice_dir(data_dir) / clip
    # Sin puntos extra en el nombre: whisper escribe `<nombre>.json` junto al WAV y
    # `transcribe_wav` lo busca quitando solo la última extensión (con «.16k.wav» no lo encontraba).
    wav = src.with_name(src.stem + "-16k.wav")
    try:
        if not src.is_file() or src.is_symlink():
            raise not_found("Grabación")
        if src.stat().st_size > MAX_CLIP_BYTES:
            raise bad_request("clip_too_long", "La grabación es demasiado larga (máximo 60 s)")
        if not transcription.ready(db, data_dir):
            raise conflict(
                "stt_missing",
                "Falta el modelo de transcripción. Descárgalo en Ajustes → Transcripción.",
            )
        if db.execute(
            "SELECT 1 FROM jobs WHERE status = 'running' AND type = 'transcribe' LIMIT 1"
        ).fetchone():
            raise conflict(
                "busy", "Hay una transcripción de clase en marcha. Escribe el mensaje o espera."
            )
        try:
            audio.normalize(src, wav, 0, lambda _f: None, lambda: False)
            if wav_duration_ms(wav) > MAX_CLIP_MS:
                raise bad_request("clip_too_long", "La grabación es demasiado larga (máximo 60 s)")
            started = time.monotonic()
            pieces, _ = transcribe_wav(
                wav,
                models.model_path(data_dir, transcription.chosen_model(db)),
                models.model_path(data_dir, models.VAD),
                "en",
                0,
                lambda: time.monotonic() - started > 60,
            )
        except (audio.AudioError, SttError) as e:
            raise AppError(422, e.code, e.message) from e
        except audio.Cancelled as e:
            raise AppError(409, "timeout", "La transcripción tardó demasiado") from e
        except (OSError, ValueError) as e:
            log.exception("Fallo al transcribir el mensaje de voz")
            raise AppError(
                422, "stt_failed", "No se pudo transcribir el mensaje. Prueba otra vez o escríbelo."
            ) from e
        return re.sub(r"\s+", " ", " ".join(p.text for p in pieces)).strip()[:2000]
    finally:
        # Nada del mensaje se queda en el disco: ni el audio ni la transcripción de whisper.
        for leftover in (src, wav, wav.with_suffix(".json"), wav.with_suffix(".part.wav")):
            leftover.unlink(missing_ok=True)
