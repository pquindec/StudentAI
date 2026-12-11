-- 0011: módulo de idiomas (Fase 11). Práctica de conversación con un tutor local que corrige
-- cada mensaje, y tarjetas de tus errores con repetición espaciada (FSRS), todo separado de las
-- asignaturas. Por ahora solo inglés ('en'); el CHECK se amplía con otra migración.

CREATE TABLE language_sessions (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    language   TEXT NOT NULL CHECK (language IN ('en')),
    level      TEXT NOT NULL CHECK (level IN ('A2', 'B1', 'B2', 'C1')),
    topic      TEXT NOT NULL CHECK (topic IN ('day', 'university', 'work', 'free', 'interview',
                                              'restaurant', 'travel')),
    title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
    ended_at   TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_language_sessions_owner ON language_sessions (owner_id, updated_at);

-- Un turno es un mensaje tuyo (con sus correcciones) o una respuesta del tutor.
CREATE TABLE language_turns (
    id               TEXT PRIMARY KEY,
    session_id       TEXT NOT NULL REFERENCES language_sessions (id) ON DELETE CASCADE,
    position         INTEGER NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('user', 'tutor')),
    text             TEXT NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 2000),
    corrected        TEXT,                -- tu mensaje con los errores corregidos
    natural          TEXT,                -- cómo lo diría un nativo
    corrections_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(corrections_json)),
    model            TEXT,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (session_id, position)
);

CREATE TABLE language_cards (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    language   TEXT NOT NULL CHECK (language IN ('en')),
    front      TEXT NOT NULL CHECK (length(trim(front)) BETWEEN 1 AND 2000),
    back       TEXT NOT NULL CHECK (length(trim(back)) BETWEEN 1 AND 4000),
    turn_id    TEXT REFERENCES language_turns (id) ON DELETE SET NULL,
    suspended  INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_language_cards_owner ON language_cards (owner_id, language);
-- La misma frase no se guarda dos veces como tarjeta.
CREATE UNIQUE INDEX idx_language_cards_front ON language_cards (owner_id, language, front);

-- Estado FSRS y repasos: mismas columnas que card_states/card_reviews (mismo planificador).
CREATE TABLE language_card_states (
    card_id        TEXT PRIMARY KEY REFERENCES language_cards (id) ON DELETE CASCADE,
    state          TEXT NOT NULL DEFAULT 'new'
                   CHECK (state IN ('new', 'learning', 'review', 'relearning')),
    step           INTEGER,
    stability      REAL,
    difficulty     REAL,
    due_at         TEXT NOT NULL,
    last_review_at TEXT,
    reps           INTEGER NOT NULL DEFAULT 0,
    lapses         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_language_card_states_due ON language_card_states (due_at);

CREATE TABLE language_card_reviews (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id        TEXT NOT NULL REFERENCES language_cards (id) ON DELETE CASCADE,
    rating         INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4),
    reviewed_at    TEXT NOT NULL,
    duration_ms    INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
    state_before   TEXT NOT NULL,
    elapsed_days   REAL,
    scheduled_days REAL NOT NULL
);
CREATE INDEX idx_language_card_reviews_card ON language_card_reviews (card_id, reviewed_at);
