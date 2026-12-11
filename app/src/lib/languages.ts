/** Utilidades del módulo de idiomas (Fase 11). */

import type { LangLevel } from './api'

export type DiffPart = { text: string; kind: 'same' | 'del' | 'add' }

const norm = (w: string) =>
  w
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[^\p{L}\p{N}']/gu, '')

/**
 * Diferencia palabra a palabra entre tu mensaje y el corregido (LCS). La puntuación y las
 * mayúsculas no cuentan como cambio: el tutor no las corrige.
 */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.split(/\s+/).filter(Boolean)
  const b = after.split(/\s+/).filter(Boolean)
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] =
        norm(a[i]) === norm(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: DiffPart[] = []
  const push = (text: string, kind: DiffPart['kind']) => {
    const last = out[out.length - 1]
    if (last && last.kind === kind) last.text += ` ${text}`
    else out.push({ text, kind })
  }
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (norm(a[i]) === norm(b[j])) {
      push(b[j], 'same')
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push(a[i++], 'del')
    else push(b[j++], 'add')
  }
  while (i < n) push(a[i++], 'del')
  while (j < m) push(b[j++], 'add')
  return out
}

/** ¿Hay algún cambio real (no solo puntuación o mayúsculas)? */
export const hasChanges = (before: string, after: string) =>
  wordDiff(before, after).some((p) => p.kind !== 'same')

export interface VoicePrefs {
  voice: string | null // null: la voz del sistema
  rates: Partial<Record<LangLevel, number>> // palabras por minuto elegidas a mano, por nivel
  auto: boolean // leer en voz alta cada respuesta del tutor
  autoSend: boolean // al dejar de hablar, el mensaje de voz se envía solo
  continuous: boolean // cuando el tutor termina, vuelve a escuchar (conversación continua)
}

const KEY = 'languages.voice'

/** Velocidad de serie según el nivel: más despacio en A2 para entender al tutor. */
export const RATE_BY_LEVEL: Record<LangLevel, number> = { A2: 120, B1: 140, B2: 160, C1: 180 }
const LEVELS = Object.keys(RATE_BY_LEVEL) as LangLevel[]
const validRate = (n: unknown): n is number => typeof n === 'number' && n >= 90 && n <= 300

/** Velocidad del tutor para un nivel: la elegida a mano o la de serie de ese nivel. */
export const rateFor = (p: VoicePrefs, level: LangLevel): number =>
  p.rates[level] ?? RATE_BY_LEVEL[level]

export const DEFAULT_VOICE: VoicePrefs = {
  voice: 'Samantha',
  rates: {},
  auto: true,
  autoSend: true,
  continuous: true,
}

/** Preferencias de voz de este equipo (localStorage; si no está disponible, las de serie). */
export function loadVoicePrefs(): VoicePrefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return DEFAULT_VOICE
    const p = JSON.parse(raw) as Partial<VoicePrefs>
    return {
      voice: typeof p.voice === 'string' || p.voice === null ? p.voice : DEFAULT_VOICE.voice,
      // La velocidad única de antes (`rate`) no se hereda: cada nivel empieza con la suya.
      rates: Object.fromEntries(
        LEVELS.flatMap((l) => (validRate(p.rates?.[l]) ? [[l, p.rates[l]]] : [])),
      ),
      auto: typeof p.auto === 'boolean' ? p.auto : DEFAULT_VOICE.auto,
      autoSend: typeof p.autoSend === 'boolean' ? p.autoSend : DEFAULT_VOICE.autoSend,
      continuous: typeof p.continuous === 'boolean' ? p.continuous : DEFAULT_VOICE.continuous,
    }
  } catch {
    return DEFAULT_VOICE
  }
}

export function saveVoicePrefs(p: VoicePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    // sin almacenamiento: se usan las de serie la próxima vez
  }
}
