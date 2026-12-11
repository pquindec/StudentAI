import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Card, ErrorText, Loading } from '../components/ui'
import { es } from '../i18n/es'
import { api, type Rating } from '../lib/api'
import { formatInterval, ratingFromKey } from '../lib/flashcards'
import { formatDate } from '../lib/format'
import { useNavigate } from '../lib/nav'
import { errorMessage, useQuery } from '../lib/useQuery'

const TONE: Record<Rating, string> = {
  1: 'border-red-300 hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-950',
  2: 'border-amber-300 hover:bg-amber-50 dark:border-amber-800 dark:hover:bg-amber-950',
  3: 'border-emerald-300 hover:bg-emerald-50 dark:border-emerald-800 dark:hover:bg-emerald-950',
  4: 'border-sky-300 hover:bg-sky-50 dark:border-sky-800 dark:hover:bg-sky-950',
}

/** Repaso FSRS de las tarjetas de tus errores de inglés (mismas teclas que las flashcards). */
export function LangReview() {
  const navigate = useNavigate()
  const q = useQuery(() => api.langStudy(), [])
  const [shownFor, setShownFor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(0)
  const started = useRef(0)
  const s = q.data
  const card = s?.card ?? null
  const cardId = card?.id
  const shown = cardId != null && shownFor === cardId
  const show = useCallback(() => setShownFor(cardId ?? null), [cardId])

  useEffect(() => {
    started.current = performance.now()
  }, [cardId])

  const rate = useCallback(
    async (rating: Rating) => {
      if (!cardId || busy) return
      setBusy(true)
      setError(null)
      try {
        await api.reviewLangCard(cardId, rating, Math.round(performance.now() - started.current))
        setDone((n) => n + 1)
        q.reload()
      } catch (e) {
        setError(errorMessage(e))
      } finally {
        setBusy(false)
      }
    },
    [cardId, busy, q],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!cardId || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) return
      if (e.key === ' ' && !shown) {
        e.preventDefault()
        show()
        return
      }
      const r = shown ? ratingFromKey(e.key) : null
      if (r) {
        e.preventDefault()
        void rate(r)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cardId, shown, rate, show])

  const exit = () => navigate({ name: 'languages' })

  return (
    <div className="mx-auto max-w-3xl px-10 py-10">
      <div className="mb-6 flex items-center gap-3">
        <button type="button" className="text-sm text-zinc-500 hover:underline" onClick={exit}>
          ← {es.languages.reviewBack}
        </button>
        <span className="flex-1 text-center text-sm font-medium">{es.languages.reviewTitle}</span>
        {s && card && (
          <span className="text-xs text-zinc-500 tabular-nums">
            {es.review.remaining(s.learning, s.review, s.new)}
          </span>
        )}
      </div>
      <ErrorText>{error ?? q.error}</ErrorText>
      {!s ? (
        <Loading />
      ) : !card ? (
        <Card className="space-y-3 text-center">
          <h1 className="text-xl font-semibold">{es.review.done}</h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{es.review.doneBody(done)}</p>
          {s.next_due_at && (
            <p className="text-sm text-zinc-500">{es.review.nextAt(formatDate(s.next_due_at))}</p>
          )}
          <Button onClick={exit}>{es.common.back}</Button>
        </Card>
      ) : (
        <div className="space-y-4">
          <Card className="space-y-6 py-8">
            <p className="text-center text-xs text-zinc-500">{es.languages.reviewPrompt}</p>
            <p className="text-center text-lg font-medium whitespace-pre-wrap" lang="en">
              {card.front}
            </p>
            {shown && (
              <>
                <hr className="border-zinc-200 dark:border-zinc-800" />
                <p className="text-center whitespace-pre-wrap" lang="en">
                  {card.back}
                </p>
              </>
            )}
          </Card>
          {!shown ? (
            <div className="flex justify-center">
              <Button variant="primary" onClick={show}>
                {es.review.show}{' '}
                <span className="ml-2 text-xs opacity-70">{es.review.showKey}</span>
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2">
              {s.intervals.map((i) => (
                <button
                  key={i.rating}
                  type="button"
                  disabled={busy}
                  onClick={() => void rate(i.rating)}
                  className={`flex flex-col items-center gap-0.5 rounded-lg border px-2 py-2 text-sm disabled:opacity-50 ${TONE[i.rating]}`}
                >
                  <span className="font-medium">{es.review.ratings[i.rating]}</span>
                  <span className="text-xs text-zinc-500 tabular-nums">
                    {formatInterval(i.seconds)} · {i.rating}
                  </span>
                </button>
              ))}
            </div>
          )}
          <p className="text-center text-xs text-zinc-500">{es.review.keysHint}</p>
        </div>
      )}
    </div>
  )
}
