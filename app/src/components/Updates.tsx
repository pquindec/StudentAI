import { useState } from 'react'
import { es } from '../i18n/es'
import { native, nativeError, type UpdateInfo } from '../lib/api'
import { Button, Card, ErrorText } from './ui'

type State =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'available'; info: UpdateInfo }
  | { kind: 'installing'; info: UpdateInfo; mb: number; total: number | null }

/** «Buscar actualizaciones»: nada se consulta hasta que el usuario lo pide. */
export function UpdatesPanel() {
  const U = es.updates
  const [state, setState] = useState<State>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  if (!native) return null
  const n = native

  const check = async () => {
    setError(null)
    setState({ kind: 'checking' })
    try {
      const info = await n.checkUpdate()
      setState(info ? { kind: 'available', info } : { kind: 'current' })
    } catch (e) {
      setError(nativeError(e))
      setState({ kind: 'idle' })
    }
  }

  const install = async (info: UpdateInfo) => {
    setError(null)
    setState({ kind: 'installing', info, mb: 0, total: null })
    const off = await n.onUpdateProgress((p) =>
      setState({ kind: 'installing', info, mb: p.downloaded / 1e6, total: p.total }),
    )
    try {
      await n.installUpdate() // si todo va bien, la app se reinicia aquí
    } catch (e) {
      setError(nativeError(e))
      setState({ kind: 'available', info })
    } finally {
      off()
    }
  }

  return (
    <Card className="space-y-3">
      <h2 className="font-medium">{U.title}</h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {U.installed(__APP_VERSION__)} {U.hint}
      </p>
      <ErrorText>{error}</ErrorText>
      {state.kind === 'current' && <p className="text-sm">{U.upToDate(__APP_VERSION__)}</p>}
      {(state.kind === 'available' || state.kind === 'installing') && (
        <div className="space-y-2 text-sm">
          <p className="font-medium">{U.available(state.info.version, state.info.current)}</p>
          {state.info.notes && (
            <p className="whitespace-pre-line text-zinc-600 dark:text-zinc-400">
              {state.info.notes}
            </p>
          )}
        </div>
      )}
      <div className="flex items-center gap-3">
        {state.kind === 'available' ? (
          <Button variant="primary" onClick={() => void install(state.info)}>
            {U.install}
          </Button>
        ) : state.kind === 'installing' ? (
          <span className="text-sm text-zinc-500">
            {U.installing} {U.progress(state.mb, state.total)}
          </span>
        ) : (
          <Button disabled={state.kind === 'checking'} onClick={() => void check()}>
            {state.kind === 'checking' ? U.checking : U.check}
          </Button>
        )}
      </div>
    </Card>
  )
}
