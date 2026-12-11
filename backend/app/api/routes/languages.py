"""Idiomas (Fase 11): conversación con el tutor local, voz → texto, resumen y tarjetas."""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field, StringConstraints

from app.api.deps import AppSettings, Db, Now, UserId
from app.api.routes.flashcards import IntervalOut
from app.services import flashcards as fc
from app.services import languages as svc
from app.srs import fsrs_scheduler
from app.srs.base import RATINGS

router = APIRouter(prefix="/languages", tags=["languages"])

Level = Literal["A2", "B1", "B2", "C1"]
Topic = Literal["day", "university", "work", "free", "interview", "restaurant", "travel"]
Kind = Literal[
    "grammar", "verb_tense", "vocabulary", "word_order", "preposition", "spelling", "other"
]
CardStateName = Literal["new", "learning", "review", "relearning"]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Id = Annotated[str, StringConstraints(max_length=64)]


class LangSessionIn(BaseModel):
    level: Level = "B1"
    topic: Topic = "day"
    title: Title


class LangCorrectionOut(BaseModel):
    original: str
    corrected: str
    explanation: str
    kind: Kind
    dismissed: bool = False


class LangTurnOut(BaseModel):
    id: str
    position: int
    role: Literal["user", "tutor"]
    text: str
    corrected: str | None
    natural: str | None
    corrections: list[LangCorrectionOut]
    created_at: str


class LangSessionOut(BaseModel):
    id: str
    language: Literal["en"]
    level: Level
    topic: Topic
    title: str
    ended_at: str | None
    created_at: str
    updated_at: str


class LangSessionListOut(LangSessionOut):
    messages: int
    corrections: int
    preview: str | None


class LangSummaryOut(BaseModel):
    messages: int
    words: int
    corrections: int
    by_kind: dict[str, int]
    turns_with_errors: list[str]


class LangSessionDetailOut(LangSessionOut):
    turns: list[LangTurnOut]
    summary: LangSummaryOut


class LangMessageIn(BaseModel):
    text: Text


class LangDismissIn(BaseModel):
    dismissed: bool = True


class LangCardsIn(BaseModel):
    turn_ids: list[Id] = Field(default_factory=list, max_length=200)  # vacío: todos con errores


class LangCardsCreatedOut(BaseModel):
    created: int
    skipped: int  # ya estaban en tus tarjetas


class LangCardOut(BaseModel):
    id: str
    front: str
    back: str
    state: CardStateName
    due_at: str
    reps: int
    lapses: int
    mastered: bool
    suspended: bool
    created_at: str


class LangCardPatch(BaseModel):
    suspended: bool


class LangStudyOut(BaseModel):
    card: LangCardOut | None
    intervals: list[IntervalOut]
    learning: int
    review: int
    new: int
    next_due_at: str | None


class LangReviewIn(BaseModel):
    rating: Literal[1, 2, 3, 4]
    duration_ms: int = Field(0, ge=0, le=3_600_000)


class LangTranscribeIn(BaseModel):
    clip: Annotated[str, StringConstraints(max_length=64)]


class LangTranscribeOut(BaseModel):
    text: str


def _session_out(row: dict[str, Any]) -> dict[str, Any]:
    return {k: row[k] for k in LangSessionOut.model_fields}


def _detail(db: Db, session: dict[str, Any]) -> LangSessionDetailOut:
    all_turns = svc.turns(db, session["id"])
    return LangSessionDetailOut(
        **_session_out(session),
        turns=[LangTurnOut(**{k: t[k] for k in LangTurnOut.model_fields}) for t in all_turns],
        summary=LangSummaryOut(**svc.summary(all_turns)),
    )


def _card_out(row: dict[str, Any]) -> LangCardOut:
    return LangCardOut(
        id=row["id"],
        front=row["front"],
        back=row["back"],
        state=row["state"],
        due_at=row["due_at"],
        reps=row["reps"],
        lapses=row["lapses"],
        mastered=fc.is_mastered(row),
        suspended=bool(row["suspended"]),
        created_at=row["created_at"],
    )


# ------------------------------------------------------------------ conversaciones
@router.get("/sessions", response_model=list[LangSessionListOut])
def list_sessions(db: Db, user: UserId) -> list[LangSessionListOut]:
    return [
        LangSessionListOut(
            **_session_out(r), messages=r["messages"], corrections=r["corrections"],
            preview=r["preview"],
        )
        for r in svc.list_sessions(db, user)
    ]  # fmt: skip


@router.post("/sessions", response_model=LangSessionDetailOut, status_code=201)
def create_session(body: LangSessionIn, db: Db, user: UserId) -> LangSessionDetailOut:
    sid = svc.create_session(db, user, body.level, body.topic, body.title)
    return _detail(db, svc.get_session(db, user, sid))


@router.get("/sessions/{conversation_id}", response_model=LangSessionDetailOut)
def get_session(conversation_id: str, db: Db, user: UserId) -> LangSessionDetailOut:
    return _detail(db, svc.get_session(db, user, conversation_id))


@router.delete("/sessions/{conversation_id}", status_code=204)
def delete_session(conversation_id: str, db: Db, user: UserId) -> Response:
    svc.get_session(db, user, conversation_id)
    db.execute(
        "DELETE FROM language_sessions WHERE id = ? AND owner_id = ?", (conversation_id, user)
    )
    return Response(status_code=204)


@router.post("/sessions/{conversation_id}/messages", response_model=LangSessionDetailOut)
def send_message(
    conversation_id: str, body: LangMessageIn, db: Db, user: UserId
) -> LangSessionDetailOut:
    """Corrige tu mensaje y devuelve la conversación con la respuesta del tutor (local)."""
    session = svc.get_session(db, user, conversation_id)
    svc.send(db, user, session, body.text)
    return _detail(db, svc.get_session(db, user, conversation_id))


@router.post("/sessions/{conversation_id}/finish", response_model=LangSessionDetailOut)
def finish_session(conversation_id: str, db: Db, user: UserId) -> LangSessionDetailOut:
    svc.finish(db, svc.get_session(db, user, conversation_id))
    return _detail(db, svc.get_session(db, user, conversation_id))


@router.put("/turns/{turn_id}/corrections/{index}", response_model=LangSessionDetailOut)
def dismiss_correction(
    turn_id: str, index: int, body: LangDismissIn, db: Db, user: UserId
) -> LangSessionDetailOut:
    """Marca una corrección como «no era un error» (no irá a las tarjetas) o la recupera."""
    turn = svc.get_turn(db, user, turn_id)
    svc.dismiss(db, turn, index, body.dismissed)
    return _detail(db, svc.get_session(db, user, turn["session_id"]))


@router.post("/sessions/{conversation_id}/cards", response_model=LangCardsCreatedOut)
def create_cards(
    conversation_id: str, body: LangCardsIn, db: Db, user: UserId
) -> LangCardsCreatedOut:
    created, skipped = svc.make_cards(
        db, user, svc.get_session(db, user, conversation_id), body.turn_ids
    )
    return LangCardsCreatedOut(created=created, skipped=skipped)


# ------------------------------------------------------------------ voz
@router.post("/transcribe", response_model=LangTranscribeOut)
def transcribe(body: LangTranscribeIn, db: Db, settings: AppSettings) -> LangTranscribeOut:
    """Transcribe en inglés un clip grabado por la app (en la carpeta de práctica) y lo borra."""
    return LangTranscribeOut(text=svc.transcribe_clip(db, settings.data_dir, body.clip))


# ------------------------------------------------------------------ tarjetas
@router.get("/cards", response_model=list[LangCardOut])
def list_cards(db: Db, user: UserId) -> list[LangCardOut]:
    return [_card_out(r) for r in svc.list_cards(db, user)]


@router.patch("/cards/{language_card_id}", response_model=LangCardOut)
def update_card(language_card_id: str, body: LangCardPatch, db: Db, user: UserId) -> LangCardOut:
    svc.update_card(db, svc.get_card(db, user, language_card_id), body.suspended)
    return _card_out(svc.get_card(db, user, language_card_id))


@router.delete("/cards/{language_card_id}", status_code=204)
def delete_card(language_card_id: str, db: Db, user: UserId) -> Response:
    svc.get_card(db, user, language_card_id)
    db.execute("DELETE FROM language_cards WHERE id = ? AND owner_id = ?", (language_card_id, user))
    return Response(status_code=204)


@router.get("/study", response_model=LangStudyOut)
def study(db: Db, user: UserId, now: Now) -> LangStudyOut:
    q = svc.study_queue(db, user, now)
    card, intervals = None, []
    if q["card"]:
        row = q["card"]
        card = _card_out(row)
        preview = fsrs_scheduler.default().preview(fc.state_of(row), now)
        intervals = [
            IntervalOut(
                rating=r, due_at=fc.iso(preview[r]),
                seconds=int((preview[r] - now).total_seconds()),
            )
            for r in RATINGS
        ]  # fmt: skip
    return LangStudyOut(
        card=card,
        intervals=intervals,
        learning=q["learning"],
        review=q["review"],
        new=q["new"],
        next_due_at=q["next_due_at"],
    )


@router.post("/cards/{language_card_id}/review", response_model=LangCardOut)
def review_card(
    language_card_id: str, body: LangReviewIn, db: Db, user: UserId, now: Now
) -> LangCardOut:
    card = svc.get_card(db, user, language_card_id)
    svc.review(db, card, body.rating, body.duration_ms, now, fsrs_scheduler.default())
    return _card_out(svc.get_card(db, user, language_card_id))
