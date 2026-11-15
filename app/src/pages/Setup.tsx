import { useEffect, useState } from 'react'
import { Button, Card, ErrorText, Loading, PageHeader } from '../components/ui'
import { es } from '../i18n/es'
import { api, native, nativeError, type SetupModel, type SetupStatus } from '../lib/api'
import { useNavigate } from '../lib/nav'
import { errorMessage, useQuery } from '../lib/useQuery'

const POLL_MS = 2000

function Done({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-emerald-700 dark:text-emerald-400">✓ {children}</p>
}

function busy(s: SetupStatus): boolean {
  return (
    !s.ollama_running ||
    s.stt_progress != null ||
    s.models.some((m) => m.progress != null && !m.installed)
  )
}

/** Asistente de configuración: Ollama, modelos y transcripción en un Mac nuevo. */
export function Setup() {
  const S = es.setup
  const navigate = useNavigate()
  const q = useQuery(() => api.setupStatus(), [])
  const [error, setError] = useState<string | null>(null)
  const s = q.data
  const { reload } = q
  const polling = !!s && busy(s)
  useEffect(() => {
    if (!polling) return
    const t = window.setInterval(() => reload(), POLL_MS)
    return () => window.clearInterval(t)
  }, [polling, reload])

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      reload()
    } catch (e) {
      setError(nativeError(e) || errorMessage(e))
    }
  }
  const finish = () =>
    act(async () => {
      await api.setupSeen()
      navigate({ name: 'dashboard' })
    })

  if (!s) {
    return (
      <div className="mx-auto max-w-3xl px-10 py-10">
        {q.error ? <ErrorText>{q.error}</ErrorText> : <Loading />}
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-10 py-10">
      <PageHeader title={S.title} subtitle={S.subtitle} />
      <ErrorText>{error}</ErrorText>

      <Card className="space-y-3">
        <p className="text-xs text-zinc-500">{S.step(1, 3)}</p>
        <h2 className="font-medium">{S.ollama}</h2>
        {s.ollama_running ? (
          <Done>{S.ollamaOk(s.ollama_version ?? '')}</Done>
        ) : (
          <>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{S.ollamaMissing}</p>
            <div className="flex gap-3">
              {native && (
                <Button
                  variant="primary"
                  onClick={() => void act(() => native!.openOllamaDownload())}
                >
                  {S.ollamaDownload}
                </Button>
              )}
              <Button onClick={() => reload()}>{S.recheck}</Button>
            </div>
          </>
        )}
      </Card>

      <Card className="space-y-3">
        <p className="text-xs text-zinc-500">{S.step(2, 3)}</p>
        <h2 className="font-medium">{S.models}</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{S.modelsHint}</p>
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {s.models.map((m) => (
            <ModelRow
              key={m.name}
              m={m}
              running={s.ollama_running}
              onPull={() => void act(() => api.pullModel(m.name))}
            />
          ))}
        </ul>
      </Card>

      <Card className="space-y-3">
        <p className="text-xs text-zinc-500">{S.step(3, 3)}</p>
        <h2 className="font-medium">{S.stt}</h2>
        <div className="space-y-1">
          <p className="text-sm font-medium">{S.tools}</p>
          {s.ffmpeg && s.whisper ? (
            <Done>{S.toolsOk}</Done>
          ) : (
            <p className="text-sm text-amber-700 dark:text-amber-400">{S.toolsMissing}</p>
          )}
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium">{S.sttModel}</p>
          {s.stt_ready ? (
            <Done>{S.installed}</Done>
          ) : s.stt_progress != null ? (
            <p className="text-sm text-zinc-500">{S.downloading(s.stt_progress)}</p>
          ) : (
            <div className="flex items-center gap-3">
              <Button onClick={() => void act(() => api.downloadModel(s.stt_model))}>
                {S.download}
              </Button>
              <span className="text-xs text-zinc-500">{S.sttModelHint}</span>
            </div>
          )}
        </div>
      </Card>

      <div className="flex items-center justify-end gap-3">
        {s.ready ? (
          <>
            <Done>{S.ready}</Done>
            <Button variant="primary" onClick={() => void finish()}>
              {S.start}
            </Button>
          </>
        ) : (
          <Button onClick={() => void finish()}>{S.later}</Button>
        )}
      </div>
    </div>
  )
}

function ModelRow({ m, running, onPull }: { m: SetupModel; running: boolean; onPull: () => void }) {
  const S = es.setup
  return (
    <li className="flex flex-wrap items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="font-mono text-sm">{m.name}</p>
        <p className="text-xs text-zinc-500">{S.purpose[m.purpose]}</p>
        {m.error && <ErrorText>{m.error}</ErrorText>}
      </div>
      {m.installed ? (
        <Done>{S.installed}</Done>
      ) : m.progress != null ? (
        <span className="text-sm text-zinc-500">{S.downloading(m.progress)}</span>
      ) : running ? (
        <Button variant={m.required ? 'primary' : 'secondary'} onClick={onPull}>
          {S.download}
        </Button>
      ) : (
        <span className="text-xs text-zinc-500">{S.needsOllama}</span>
      )}
    </li>
  )
}
