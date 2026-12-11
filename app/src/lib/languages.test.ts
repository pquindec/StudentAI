import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VOICE,
  hasChanges,
  loadVoicePrefs,
  RATE_BY_LEVEL,
  rateFor,
  saveVoicePrefs,
  wordDiff,
} from './languages'

describe('wordDiff', () => {
  it('marca la palabra cambiada', () => {
    expect(wordDiff('Yesterday I go to the cinema', 'Yesterday I went to the cinema')).toEqual([
      { text: 'Yesterday I', kind: 'same' },
      { text: 'go', kind: 'del' },
      { text: 'went', kind: 'add' },
      { text: 'to the cinema', kind: 'same' },
    ])
  })

  it('detecta palabras añadidas y quitadas', () => {
    expect(wordDiff('I am agree', 'I agree')).toEqual([
      { text: 'I', kind: 'same' },
      { text: 'am', kind: 'del' },
      { text: 'agree', kind: 'same' },
    ])
    expect(wordDiff('She like it', 'She likes it a lot')).toEqual([
      { text: 'She', kind: 'same' },
      { text: 'like', kind: 'del' },
      { text: 'likes', kind: 'add' },
      { text: 'it', kind: 'same' },
      { text: 'a lot', kind: 'add' },
    ])
  })

  it('ignora puntuación, mayúsculas y apóstrofos tipográficos', () => {
    expect(hasChanges("i don't know", 'I don’t know.')).toBe(false)
    expect(hasChanges('I has a dog', 'I have a dog')).toBe(true)
    expect(wordDiff('', '')).toEqual([])
  })
})

describe('preferencias de voz', () => {
  beforeEach(() => {
    const items = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('sin almacenamiento usa los valores de serie', () => {
    vi.unstubAllGlobals()
    expect(loadVoicePrefs()).toEqual(DEFAULT_VOICE)
    expect(() => saveVoicePrefs(DEFAULT_VOICE)).not.toThrow()
  })

  it('guarda y carga, y descarta valores no válidos', () => {
    expect(loadVoicePrefs()).toEqual(DEFAULT_VOICE)
    const mine = {
      voice: 'Daniel',
      rates: { A2: 100, C1: 200 },
      auto: false,
      autoSend: false,
      continuous: false,
    }
    saveVoicePrefs(mine)
    expect(loadVoicePrefs()).toEqual(mine)
    // Preferencias de antes (una sola `rate`): no se hereda, cada nivel usa la suya de serie.
    localStorage.setItem(
      'languages.voice',
      JSON.stringify({ voice: 'Daniel', rate: 200, auto: false }),
    )
    expect(loadVoicePrefs()).toEqual({ ...DEFAULT_VOICE, voice: 'Daniel', auto: false })
    localStorage.setItem(
      'languages.voice',
      JSON.stringify({
        voice: 3,
        rates: { A2: 999, B1: 'x', XX: 150 },
        auto: 'x',
        autoSend: 1,
        continuous: 'y',
      }),
    )
    expect(loadVoicePrefs()).toEqual(DEFAULT_VOICE)
    localStorage.setItem('languages.voice', '{roto')
    expect(loadVoicePrefs()).toEqual(DEFAULT_VOICE)
  })

  it('la velocidad depende del nivel, salvo que se haya elegido a mano', () => {
    expect(rateFor(DEFAULT_VOICE, 'A2')).toBe(120)
    expect(rateFor(DEFAULT_VOICE, 'B1')).toBe(140)
    expect(rateFor(DEFAULT_VOICE, 'B2')).toBe(160)
    expect(rateFor(DEFAULT_VOICE, 'C1')).toBe(180)
    const mine = { ...DEFAULT_VOICE, rates: { A2: 100 } }
    expect(rateFor(mine, 'A2')).toBe(100)
    expect(rateFor(mine, 'B1')).toBe(RATE_BY_LEVEL.B1)
  })
})
