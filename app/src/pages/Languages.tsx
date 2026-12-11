import { useState } from 'react'
import {
  Button,
  Card,
  ConfirmButton,
  ErrorText,
  Field,
  inputClass,
  Loading,
  PageHeader,
} from '../components/ui'
import { es } from '../i18n/es'
import { api, type LangCard, type LangLevel, type LangTopic } from '../lib/api'
import { formatDate } from '../lib/format'
import { useNavigate } from '../lib/nav'
import { errorMessage, useQuery } from '../lib/useQuery'

const LEVELS: LangLevel[] = ['A2', 'B1', 'B2', 'C1']
const TOPICS: LangTopic[] = [
  'day',
  'university',
  'work',
  'free',
  'interview',
  'restaurant',
  'travel',
]
const LAST_KEY = 'languages.last'

function loadLast(): { level: LangLevel; topic: LangTopic } {
  try {
    const p = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}') as Record<string, unknown>
    return {
      level: LEVELS.includes(p.level as LangLevel) ? (p.level as LangLevel) : 'B1',
      topic: TOPICS.includes(p.topic as LangTopic) ? (p.topic as LangTopic) : 'day',
    }
  } catch {
    return { level: 'B1', topic: 'day' }
  }
}

export function Languages() {
  const [tab, setTab] = useState<'conversations' | 'cards'>('conversations')
  const navigate = useNavigate()
  const study = useQuery(() => api.langStudy(), [])
  const due = study.data ? study.data.learning + study.data.review + study.data.new : 0
  return (
    <div className="mx-auto max-w-4xl px-10 py-10">
      <PageHeader
        title={es.languages.title}
        subtitle={es.languages.subtitle}
        actions={
          <Button
            variant={due ? 'primary' : 'secondary'}
            onClick={() => navigate({ name: 'langReview' })}
          >
            {es.languages.reviewButton(due)}
          </Button>
        }
      />
      <div role="tablist" className="mb-5 flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
        {(['conversations', 'cards'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${
              tab === t
                ? 'border-accent-600 font-medium text-accent-700 dark:text-accent-300'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            {es.languages.tabs[t]}
          </button>
        ))}
      </div>
      {tab === 'conversations' ? <Conversations /> : <Cards onChange={study.reload} />}
    </div>
  )
}

function Conversations() {
  const navigate = useNavigate()
  const q = useQuery(() => api.langSessions(), [])
  const [choice, setChoice] = useState(loadLast)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const start = async () => {
    setBusy(true)
    setError(null)
    try {
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify(choice))
      } catch {
        // sin almacenamiento: no se recuerda la elección
      }
      const s = await api.createLangSession({
        level: choice.level,
        topic: choice.topic,
        title: es.languages.topics[choice.topic],
      })
      navigate({ name: 'langSession', id: s.id })
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <Card className="space-y-4">
        <h2 className="text-base font-semibold">{es.languages.newTitle}</h2>
        <div className="grid grid-cols-2 gap-4">
          <Field label={es.languages.level}>
            <select
              className={inputClass}
              value={choice.level}
              onChange={(e) => setChoice({ ...choice, level: e.target.value as LangLevel })}
            >
              {LEVELS.map((l) => (
                <option key={l} value={l}>
                  {es.languages.levels[l]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={es.languages.topic}>
            <select
              className={inputClass}
              value={choice.topic}
              onChange={(e) => setChoice({ ...choice, topic: e.target.value as LangTopic })}
            >
              {TOPICS.map((t) => (
                <option key={t} value={t}>
                  {es.languages.topics[t]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" disabled={busy} onClick={() => void start()}>
          {es.languages.start}
        </Button>
      </Card>

      <ErrorText>{q.error}</ErrorText>
      {!q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <p className="text-sm text-zinc-500">{es.languages.empty}</p>
      ) : (
        <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {q.data.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-3">
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => navigate({ name: 'langSession', id: s.id })}
              >
                <span className="block text-sm font-medium">
                  {s.title}{' '}
                  <span className="font-normal text-zinc-500">
                    · {es.languages.levels[s.level]}
                    {s.ended_at ? ` · ${es.languages.ended}` : ''}
                  </span>
                </span>
                {s.preview && (
                  <span
                    className="block truncate text-sm text-zinc-600 dark:text-zinc-400"
                    lang="en"
                  >
                    {s.preview}
                  </span>
                )}
                <span className="block text-xs text-zinc-500">
                  {formatDate(s.updated_at)} · {es.languages.sessionMeta(s.messages, s.corrections)}
                </span>
              </button>
              <ConfirmButton
                label={es.languages.deleteSession}
                title={es.languages.deleteSessionTitle}
                body={es.languages.deleteSessionBody}
                onConfirm={async () => {
                  await api.deleteLangSession(s.id)
                  q.reload()
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Cards({ onChange }: { onChange: () => void }) {
  const q = useQuery(() => api.langCards(), [])
  const [error, setError] = useState<string | null>(null)
  const toggle = async (c: LangCard) => {
    setError(null)
    try {
      await api.updateLangCard(c.id, !c.suspended)
      q.reload()
      onChange()
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  return (
    <div className="space-y-3">
      <ErrorText>{error ?? q.error}</ErrorText>
      {!q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <p className="text-sm text-zinc-500">{es.languages.cardsEmpty}</p>
      ) : (
        <ul className="space-y-2">
          {q.data.map((c) => (
            <li
              key={c.id}
              className={`rounded-xl border border-zinc-200 p-4 dark:border-zinc-800 ${c.suspended ? 'opacity-60' : ''}`}
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1 space-y-2" lang="en">
                  <p className="text-sm text-red-700 line-through decoration-red-300 dark:text-red-300">
                    {c.front}
                  </p>
                  <p className="text-sm whitespace-pre-wrap">{c.back}</p>
                  <p className="text-xs text-zinc-500" lang="es">
                    {c.suspended ? `${es.languages.suspended} · ` : ''}
                    {es.flashcards.state[c.state]}
                    {c.mastered ? ` · ${es.flashcards.mastered}` : ''}
                  </p>
                </div>
                <Button variant="ghost" onClick={() => void toggle(c)}>
                  {c.suspended ? es.languages.unsuspend : es.languages.suspend}
                </Button>
                <ConfirmButton
                  label={es.languages.deleteCard}
                  title={es.languages.deleteCardTitle}
                  onConfirm={async () => {
                    await api.deleteLangCard(c.id)
                    q.reload()
                    onChange()
                  }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
