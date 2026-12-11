import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Card, ErrorText, Field, inputClass, Loading } from '../components/ui'
import { es } from '../i18n/es'
import {
  api,
  type LangLevel,
  type LangSessionDetail,
  type LangTurn,
  native,
  nativeError,
  type Voice,
} from '../lib/api'
import { formatDuration } from '../lib/format'
import {
  type DiffPart,
  hasChanges,
  loadVoicePrefs,
  rateFor,
  saveVoicePrefs,
  type VoicePrefs,
  wordDiff,
} from '../lib/languages'
import { useNavigate } from '../lib/nav'
import { errorMessage, useQuery } from '../lib/useQuery'

// ------------------------------------------------------------------ voz del tutor
function useVoice(level: LangLevel) {
  const [prefs, setPrefsState] = useState<VoicePrefs>(loadVoicePrefs)
  const [voices, setVoices] = useState<Voice[]>([])
  const [speaking, setSpeaking] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!native) return
    let alive = true
    native.voices().then(
      (v) => alive && setVoices(v),
      () => undefined,
    )
    return () => {
      alive = false
      void native?.stopSpeaking()
    }
  }, [])

  const setPrefs = (p: VoicePrefs) => {
    setPrefsState(p)
    saveVoicePrefs(p)
  }

  /** Lee el texto; devuelve true si terminó de hablar (no se interrumpió ni falló). */
  const play = useCallback(
    async (id: string, text: string): Promise<boolean> => {
      if (!native) return false
      setError(null)
      setSpeaking(id)
      const voice = prefs.voice && voices.some((v) => v.name === prefs.voice) ? prefs.voice : null
      try {
        return !(await native.speak(text, voice, rateFor(prefs, level)))
      } catch (e) {
        setError(nativeError(e))
        return false
      } finally {
        setSpeaking((cur) => (cur === id ? null : cur))
      }
    },
    [prefs, voices, level],
  )

  const stop = useCallback(() => {
    setSpeaking(null)
    void native?.stopSpeaking()
  }, [])

  return { prefs, setPrefs, voices, speaking, play, stop, error, level }
}

// ------------------------------------------------------------------ micrófono
type MicState = 'idle' | 'recording' | 'transcribing'

interface MicHandlers {
  /** Texto transcrito; `auto`: se paró solo o con «Enviar ya» y hay que enviarlo directamente. */
  onText: (text: string, auto: boolean) => void
  /** No se oyó a nadie o falló: la conversación continua se detiene. */
  onIdle: () => void
  /** Al dejar de hablar el mensaje se envía solo. */
  autoSend: boolean
}

function useMic(handlers: MicHandlers) {
  const [state, setState] = useState<MicState>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const [voiced, setVoiced] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const stopping = useRef(false)
  const h = useRef(handlers)
  useEffect(() => {
    h.current = handlers
  })

  const stop = useCallback(async (auto: boolean) => {
    if (!native || stopping.current) return
    stopping.current = true
    setState('transcribing')
    try {
      const clip = await native.stopClip()
      const { text } = await api.transcribeClip(clip.clip)
      if (text) h.current.onText(text, auto)
      else {
        setError(clip.heard ? es.languages.emptyTranscript : es.languages.noSound)
        h.current.onIdle()
      }
    } catch (e) {
      setError(typeof e === 'string' ? e : errorMessage(e))
      h.current.onIdle()
    } finally {
      stopping.current = false
      setState('idle')
      setLevel(0)
      setVoiced(false)
    }
  }, [])

  const cancel = useCallback(() => {
    void native?.cancelClip()
    setState('idle')
    setLevel(0)
    setVoiced(false)
  }, [])

  useEffect(() => {
    if (state !== 'recording' || !native) return
    const t = window.setInterval(() => {
      void native?.clipStatus().then((s) => {
        if (!s.active || stopping.current) return
        setElapsed(s.elapsed_ms)
        setLevel(s.level)
        setVoiced(s.speaking)
        if (s.error) setError(s.error)
        if (s.full) void stop(h.current.autoSend)
        else if (s.ended && h.current.autoSend) void stop(true)
        else if (s.no_speech && h.current.autoSend) {
          cancel()
          setError(es.languages.noHear)
          h.current.onIdle()
        }
      })
    }, 150)
    return () => window.clearInterval(t)
  }, [state, stop, cancel])

  // Al salir de la pantalla no queda nada grabando.
  useEffect(
    () => () => {
      void native?.cancelClip()
    },
    [],
  )

  const start = useCallback(async () => {
    if (!native || stopping.current) return
    setError(null)
    try {
      await native.startClip()
      setElapsed(0)
      setVoiced(false)
      setState('recording')
    } catch (e) {
      setError(nativeError(e))
      h.current.onIdle()
    }
  }, [])

  return { state, elapsed, level, voiced, error, start, stop, cancel }
}

// ------------------------------------------------------------------ piezas
function Diff({ parts }: { parts: DiffPart[] }) {
  return (
    <span lang="en">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && ' '}
          {p.kind === 'same' ? (
            p.text
          ) : p.kind === 'del' ? (
            <del className="text-red-700 decoration-red-400 dark:text-red-300">{p.text}</del>
          ) : (
            <ins className="font-medium text-emerald-700 no-underline dark:text-emerald-300">
              {p.text}
            </ins>
          )}
        </span>
      ))}
    </span>
  )
}

function UserTurn({
  turn,
  onDismiss,
}: {
  turn: LangTurn
  onDismiss: (index: number, dismissed: boolean) => void
}) {
  const changed = !!turn.corrected && hasChanges(turn.text, turn.corrected)
  const natural =
    turn.natural && hasChanges(turn.corrected ?? turn.text, turn.natural) ? turn.natural : null
  return (
    <div className="ml-12 space-y-2">
      <div className="rounded-xl bg-accent-50 px-4 py-2.5 dark:bg-accent-700/20">
        <p className="mb-0.5 text-xs font-medium text-zinc-500">{es.languages.you}</p>
        <p className="text-sm whitespace-pre-wrap" lang="en">
          {turn.text}
        </p>
      </div>
      {changed || turn.corrections.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3 text-sm dark:border-amber-900/60 dark:bg-amber-950/20">
          {changed && turn.corrected && (
            <p>
              <span className="mr-1 text-xs font-medium text-zinc-500">
                {es.languages.yourText}
              </span>
              <Diff parts={wordDiff(turn.text, turn.corrected)} />
            </p>
          )}
          {turn.corrections.length > 0 && (
            <ul className="space-y-1.5">
              {turn.corrections.map((c, i) => (
                <li key={i} className={c.dismissed ? 'opacity-50' : ''}>
                  <span className="mr-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                    {es.languages.kinds[c.kind]}
                  </span>
                  <span lang="en">
                    <del className="text-red-700 dark:text-red-300">{c.original}</del> →{' '}
                    <strong className="text-emerald-700 dark:text-emerald-300">
                      {c.corrected}
                    </strong>
                  </span>
                  {c.explanation && (
                    <span className="text-zinc-600 dark:text-zinc-400">. {c.explanation}</span>
                  )}{' '}
                  <button
                    type="button"
                    className="text-xs text-zinc-500 hover:underline"
                    onClick={() => onDismiss(i, !c.dismissed)}
                  >
                    {c.dismissed ? es.languages.restore : es.languages.notAnError}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {natural && (
            <p>
              <span className="mr-1 text-xs font-medium text-zinc-500">{es.languages.natural}</span>
              <span lang="en">{natural}</span>
            </p>
          )}
        </div>
      ) : (
        <p className="text-right text-xs text-emerald-700 dark:text-emerald-400">
          ✓ {es.languages.noErrors}
          {natural && (
            <span className="block text-zinc-500">
              {es.languages.natural} <span lang="en">{natural}</span>
            </span>
          )}
        </p>
      )}
    </div>
  )
}

function TutorTurn({
  turn,
  speaking,
  onPlay,
  onStop,
}: {
  turn: LangTurn
  speaking: boolean
  onPlay: () => void
  onStop: () => void
}) {
  return (
    <div className="mr-12 rounded-xl border border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
      <div className="mb-0.5 flex items-center gap-2">
        <p className="flex-1 text-xs font-medium text-zinc-500">{es.languages.tutor}</p>
        {native && (
          <button
            type="button"
            className="text-xs text-accent-700 hover:underline dark:text-accent-300"
            onClick={speaking ? onStop : onPlay}
          >
            {speaking ? `■ ${es.languages.stopVoice}` : `▶ ${es.languages.play}`}
          </button>
        )}
      </div>
      <p className="text-sm whitespace-pre-wrap" lang="en">
        {turn.text}
      </p>
    </div>
  )
}

function VoiceSettings({ v }: { v: ReturnType<typeof useVoice> }) {
  const { prefs, setPrefs, voices, level } = v
  const rate = rateFor(prefs, level)
  return (
    <Card className="space-y-3">
      <Field label={es.languages.voice}>
        <select
          className={inputClass}
          value={prefs.voice ?? ''}
          onChange={(e) => setPrefs({ ...prefs, voice: e.target.value || null })}
        >
          <option value="">{es.languages.systemVoice}</option>
          {voices.map((x) => (
            <option key={x.name} value={x.name}>
              {x.name} ({x.locale.replace('_', '-')})
            </option>
          ))}
        </select>
      </Field>
      <Field label={es.languages.rate(rate, es.languages.levels[level])}>
        <input
          type="range"
          min={90}
          max={240}
          step={10}
          value={rate}
          onChange={(e) =>
            setPrefs({ ...prefs, rates: { ...prefs.rates, [level]: Number(e.target.value) } })
          }
          className="w-full"
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={prefs.auto}
          onChange={(e) => setPrefs({ ...prefs, auto: e.target.checked })}
        />
        {es.languages.autoVoice}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={prefs.autoSend}
          onChange={(e) => setPrefs({ ...prefs, autoSend: e.target.checked })}
        />
        {es.languages.autoSend}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={prefs.continuous}
          disabled={!prefs.autoSend}
          onChange={(e) => setPrefs({ ...prefs, continuous: e.target.checked })}
        />
        {es.languages.continuous}
      </label>
    </Card>
  )
}

function Summary({ session }: { session: LangSessionDetail }) {
  const navigate = useNavigate()
  const s = session.summary
  const [picked, setPicked] = useState<Set<string>>(() => new Set(s.turns_with_errors))
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const byId = new Map(session.turns.map((t) => [t.id, t]))

  const make = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.createLangCards(session.id, [...picked])
      setResult(es.languages.cardsCreated(r.created, r.skipped))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="space-y-4">
      <h2 className="text-base font-semibold">{es.languages.summaryTitle}</h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {es.languages.summaryStats(s.messages, s.words, s.corrections)}
      </p>
      {Object.keys(s.by_kind).length > 0 && (
        <div className="flex flex-wrap gap-2">
          {Object.entries(s.by_kind).map(([k, n]) => (
            <span
              key={k}
              className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900 dark:bg-amber-900/40 dark:text-amber-200"
            >
              {es.languages.kinds[k]} · {n}
            </span>
          ))}
        </div>
      )}
      {s.turns_with_errors.length === 0 ? (
        <p className="text-sm text-emerald-700 dark:text-emerald-400">
          {es.languages.noErrorsSession}
        </p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm">{es.languages.pickForCards}</p>
          <ul className="space-y-1">
            {s.turns_with_errors.map((id) => {
              const t = byId.get(id)
              if (!t) return null
              return (
                <li key={id}>
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={picked.has(id)}
                      onChange={(e) => {
                        const next = new Set(picked)
                        if (e.target.checked) next.add(id)
                        else next.delete(id)
                        setPicked(next)
                      }}
                    />
                    <span>
                      {t.corrected ? <Diff parts={wordDiff(t.text, t.corrected)} /> : t.text}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          <ErrorText>{error}</ErrorText>
          {result ? (
            <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
              {result}
            </p>
          ) : (
            <Button
              variant="primary"
              disabled={busy || picked.size === 0}
              onClick={() => void make()}
            >
              {es.languages.makeCards(picked.size)}
            </Button>
          )}
        </div>
      )}
      <div className="flex gap-2">
        <Button onClick={() => navigate({ name: 'langReview' })}>
          {es.languages.reviewButton(0)}
        </Button>
        <Button variant="ghost" onClick={() => navigate({ name: 'languages' })}>
          {es.languages.newSession}
        </Button>
      </div>
    </Card>
  )
}

// ------------------------------------------------------------------ página
export function LangConversation({ id }: { id: string }) {
  const navigate = useNavigate()
  const q = useQuery(() => api.getLangSession(id), [id])
  const [session, setSession] = useState<LangSessionDetail | null>(null)
  const [text, setText] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showVoice, setShowVoice] = useState(false)
  const [transcribed, setTranscribed] = useState(false)
  const current = session ?? q.data ?? null
  const voice = useVoice(current?.level ?? 'B1')
  const endRef = useRef<HTMLDivElement>(null)
  const greeted = useRef(false)

  // Conversación continua: tras cada respuesta del tutor se vuelve a escuchar hasta «Parar».
  const [conversing, setConversing] = useState(false)
  const conversingRef = useRef(false)
  const setLoop = (on: boolean) => {
    conversingRef.current = on
    setConversing(on)
  }
  const sendRef = useRef<(msg?: string) => Promise<void>>(async () => undefined)

  const mic = useMic({
    autoSend: voice.prefs.autoSend,
    onText: (t, auto) => {
      if (auto) void sendRef.current(t)
      else {
        setText((cur) => (cur.trim() ? `${cur.trim()} ${t}` : t))
        setTranscribed(true)
      }
    },
    onIdle: () => setLoop(false),
  })

  const talk = () => {
    voice.stop() // que el micrófono no recoja la voz del tutor
    setLoop(voice.prefs.autoSend && voice.prefs.continuous)
    void mic.start()
  }

  const stopConversation = () => {
    setLoop(false)
    mic.cancel()
    voice.stop()
  }

  // Saludo inicial en voz alta (solo en una conversación recién empezada).
  const { play } = voice
  useEffect(() => {
    if (!current || greeted.current) return
    greeted.current = true
    const first = current.turns[0]
    if (voice.prefs.auto && current.turns.length === 1 && !current.ended_at && first)
      void play(first.id, first.text)
  }, [current, play, voice.prefs.auto])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [current?.turns.length, pending])

  /** Envía lo escrito o, si viene de la voz, el mensaje dictado directamente. */
  const send = async (spoken?: string) => {
    const msg = (spoken ?? text).trim()
    if (!msg || pending || !current) return
    setError(null)
    setPending(msg)
    if (spoken === undefined) {
      setText('')
      setTranscribed(false)
    }
    voice.stop()
    let next: LangSessionDetail
    try {
      next = await api.sendLangMessage(current.id, msg)
    } catch (e) {
      setError(errorMessage(e))
      setLoop(false)
      if (spoken !== undefined) setText((cur) => (cur.trim() ? `${cur.trim()} ${msg}` : msg))
      else setText(msg) // no se pierde lo escrito ni lo dictado
      return
    } finally {
      setPending(null)
    }
    setSession(next)
    const last = next.turns[next.turns.length - 1]
    let listen = true
    if (voice.prefs.auto && last?.role === 'tutor') listen = await voice.play(last.id, last.text)
    // Si se interrumpió al tutor (o se pulsó «Parar»), no se vuelve a escuchar solo.
    if (listen && conversingRef.current) void mic.start()
    else if (!listen) setLoop(false)
  }
  useEffect(() => {
    sendRef.current = send
  })

  const dismiss = async (turnId: string, index: number, dismissed: boolean) => {
    try {
      setSession(await api.dismissCorrection(turnId, index, dismissed))
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const finish = async () => {
    if (!current) return
    stopConversation()
    try {
      setSession(await api.finishLangSession(current.id))
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  if (!current)
    return (
      <div className="mx-auto max-w-3xl px-10 py-10">
        <ErrorText>{q.error}</ErrorText>
        {!q.error && <Loading />}
      </div>
    )

  const ended = !!current.ended_at
  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col px-10 py-8">
      <div className="mb-4 flex items-center gap-3">
        <button
          type="button"
          className="text-sm text-zinc-500 hover:underline"
          onClick={() => navigate({ name: 'languages' })}
        >
          ← {es.languages.back}
        </button>
        <span className="flex-1 text-center text-sm font-medium">
          {current.title}{' '}
          <span className="font-normal text-zinc-500">· {es.languages.levels[current.level]}</span>
        </span>
        {native && (
          <Button variant="ghost" onClick={() => setShowVoice((v) => !v)} aria-expanded={showVoice}>
            {es.languages.voiceSettings}
          </Button>
        )}
        {!ended && (
          <Button onClick={() => void finish()} disabled={!!pending}>
            {es.languages.finish}
          </Button>
        )}
      </div>
      {showVoice && (
        <div className="mb-4">
          <VoiceSettings v={voice} />
        </div>
      )}

      <div className="flex-1 space-y-4 overflow-y-auto pb-4" aria-live="polite">
        {current.turns.map((t) =>
          t.role === 'tutor' ? (
            <TutorTurn
              key={t.id}
              turn={t}
              speaking={voice.speaking === t.id}
              onPlay={() => void voice.play(t.id, t.text)}
              onStop={voice.stop}
            />
          ) : (
            <UserTurn key={t.id} turn={t} onDismiss={(i, d) => void dismiss(t.id, i, d)} />
          ),
        )}
        {pending && (
          <>
            <div className="ml-12 rounded-xl bg-accent-50 px-4 py-2.5 opacity-70 dark:bg-accent-700/20">
              <p className="text-sm whitespace-pre-wrap" lang="en">
                {pending}
              </p>
            </div>
            <p role="status" className="text-sm text-zinc-500">
              {es.languages.thinking}
            </p>
          </>
        )}
        {ended && <Summary session={current} />}
        <div ref={endRef} />
      </div>

      <ErrorText>{error ?? voice.error ?? mic.error}</ErrorText>
      {!ended && (
        <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          {mic.state === 'recording' ? (
            <div className="flex items-center gap-3 rounded-lg border border-red-300 px-3 py-2 dark:border-red-800">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" aria-hidden />
              <span className="flex-1 text-sm">
                {voice.prefs.autoSend
                  ? mic.voiced
                    ? es.languages.hearing
                    : es.languages.listening
                  : es.languages.recordingClip(formatDuration(mic.elapsed))}
              </span>
              <span
                className="h-1.5 w-24 overflow-hidden rounded bg-zinc-200 dark:bg-zinc-800"
                aria-hidden
              >
                <span
                  className="block h-full bg-emerald-500 transition-[width]"
                  style={{ width: `${Math.round(Math.min(1, mic.level * 3) * 100)}%` }}
                />
              </span>
              <Button variant="primary" onClick={() => void mic.stop(voice.prefs.autoSend)}>
                {voice.prefs.autoSend ? es.languages.sendNow : es.languages.micStop}
              </Button>
              <Button variant="ghost" onClick={conversing ? stopConversation : mic.cancel}>
                {conversing ? es.languages.stopConversation : es.languages.micCancel}
              </Button>
            </div>
          ) : conversing ? (
            <div className="flex items-center gap-3 rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
              <span className="flex-1 text-sm text-zinc-500" role="status">
                {mic.state === 'transcribing'
                  ? es.languages.sending
                  : pending
                    ? es.languages.thinking
                    : voice.speaking
                      ? es.languages.tutorSpeaking
                      : es.languages.listening}
              </span>
              <Button variant="ghost" onClick={stopConversation}>
                {es.languages.stopConversation}
              </Button>
            </div>
          ) : (
            <>
              <textarea
                className={`${inputClass} min-h-[70px] resize-y`}
                lang="en"
                spellCheck={false}
                placeholder={es.languages.placeholder}
                value={text}
                maxLength={2000}
                disabled={mic.state === 'transcribing'}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
                aria-label={es.languages.placeholder}
              />
              {transcribed && text ? (
                <p className="text-xs text-zinc-500">{es.languages.transcriptHint}</p>
              ) : (
                native &&
                voice.prefs.autoSend && (
                  <p className="text-xs text-zinc-500">{es.languages.voiceHint}</p>
                )
              )}
              <div className="flex items-center gap-2">
                {native ? (
                  <Button onClick={talk} disabled={!!pending || mic.state === 'transcribing'}>
                    🎙{' '}
                    {mic.state === 'transcribing'
                      ? voice.prefs.autoSend
                        ? es.languages.sending
                        : es.languages.transcribing
                      : es.languages.mic}
                  </Button>
                ) : (
                  <span className="text-xs text-zinc-500">{es.languages.desktopOnly}</span>
                )}
                <span className="flex-1" />
                <Button
                  variant="primary"
                  onClick={() => void send()}
                  disabled={!text.trim() || !!pending}
                >
                  {es.languages.send}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
