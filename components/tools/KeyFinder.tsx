'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Square, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ApplyKeyModal } from './ApplyKeyModal'

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11]
const MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10] // natural minor

// Krumhansl–Schmuckler key profiles (tonal hierarchy weights per scale degree).
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12)

/** Autocorrelation pitch detector → fundamental Hz, or -1 if unclear/too quiet. */
function detectPitch(buf: Float32Array, sampleRate: number): number {
  const SIZE = buf.length
  let rms = 0
  for (let i = 0; i < SIZE; i++) rms += buf[i] * buf[i]
  rms = Math.sqrt(rms / SIZE)
  if (rms < 0.01) return -1

  const thres = 0.2
  let start = 0
  let end = SIZE - 1
  while (start < SIZE / 2 && Math.abs(buf[start]) < thres) start++
  while (end > SIZE / 2 && Math.abs(buf[end]) < thres) end--
  const t = buf.subarray(start, end)
  const n = t.length
  if (n < 2) return -1

  const c = new Float32Array(n)
  for (let lag = 0; lag < n; lag++) {
    let sum = 0
    for (let i = 0; i < n - lag; i++) sum += t[i] * t[i + lag]
    c[lag] = sum
  }
  let d = 0
  while (d < n - 1 && c[d] > c[d + 1]) d++
  let maxval = -1
  let maxpos = -1
  for (let i = d; i < n; i++) if (c[i] > maxval) { maxval = c[i]; maxpos = i }
  let T0 = maxpos
  if (T0 <= 0) return -1

  // Clarity = strength of the pitch peak vs the signal's own energy. Low clarity
  // means breath, consonants or noise rather than a sung note — reject it so it
  // never pollutes the key estimate.
  const clarity = c[0] > 0 ? maxval / c[0] : 0
  if (clarity < 0.85) return -1

  const x1 = c[T0 - 1] ?? 0, x2 = c[T0], x3 = c[T0 + 1] ?? 0
  const a = (x1 + x3 - 2 * x2) / 2, b = (x3 - x1) / 2
  if (a) T0 = T0 - b / (2 * a)
  const freq = sampleRate / T0
  if (freq < 65 || freq > 1200) return -1 // sensible vocal range
  return freq
}

/** Pearson correlation between two length-12 vectors. */
function corr(x: number[], y: number[]): number {
  const n = 12
  let mx = 0, my = 0
  for (let i = 0; i < n; i++) { mx += x[i]; my += y[i] }
  mx /= n; my /= n
  let num = 0, dx = 0, dy = 0
  for (let i = 0; i < n; i++) {
    const a = x[i] - mx, b = y[i] - my
    num += a * b; dx += a * a; dy += b * b
  }
  const den = Math.sqrt(dx * dy)
  return den === 0 ? 0 : num / den
}

interface KeyGuess { root: number; minor: boolean; score: number }

/** Best-matching key(s) for a pitch-class histogram, via Krumhansl–Schmuckler. */
function findKey(hist: number[]): KeyGuess[] {
  const guesses: KeyGuess[] = []
  for (let root = 0; root < 12; root++) {
    const maj = MAJOR_PROFILE.map((_, i) => MAJOR_PROFILE[(i - root + 12) % 12])
    const min = MINOR_PROFILE.map((_, i) => MINOR_PROFILE[(i - root + 12) % 12])
    guesses.push({ root, minor: false, score: corr(hist, maj) })
    guesses.push({ root, minor: true, score: corr(hist, min) })
  }
  return guesses.sort((a, b) => b.score - a.score)
}

const keyLabel = (g: KeyGuess) => `${NOTE_NAMES[g.root]} ${g.minor ? 'minor' : 'major'}`
const scaleNotes = (g: KeyGuess) => (g.minor ? MINOR_STEPS : MAJOR_STEPS).map((s) => NOTE_NAMES[(g.root + s) % 12])

// Diatonic triads built on each scale degree, with Nashville numbers.
const MAJOR_QUAL = ['', 'm', 'm', '', '', 'm', '°']
const MINOR_QUAL = ['m', '°', '', 'm', 'm', '', '']
const MAJOR_NASH = ['1', '2m', '3m', '4', '5', '6m', '7°']
const MINOR_NASH = ['1m', '2°', '3', '4m', '5m', '6', '7']
const diatonicChords = (g: KeyGuess) => {
  const notes = scaleNotes(g)
  const quals = g.minor ? MINOR_QUAL : MAJOR_QUAL
  const nash = g.minor ? MINOR_NASH : MAJOR_NASH
  return notes.map((n, i) => ({ name: n + quals[i], nash: nash[i] }))
}

export function KeyFinder() {
  const [listening, setListening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [currentNote, setCurrentNote] = useState<string | null>(null)
  const [best, setBest] = useState<KeyGuess | null>(null)
  const [alt, setAlt] = useState<KeyGuess | null>(null)
  const [samples, setSamples] = useState(0)
  const [applyOpen, setApplyOpen] = useState(false)

  const ctxRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const rafRef = useRef<number | null>(null)
  const bufRef = useRef<Float32Array<ArrayBuffer> | null>(null)
  const histRef = useRef<number[]>(new Array(12).fill(0))
  const sampleCountRef = useRef(0)
  const lastNoteAtRef = useRef(0)
  const lastCalcRef = useRef(0)
  const prevPcRef = useRef(-1)
  const runLenRef = useRef(0)

  const stop = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    analyserRef.current = null
    if (ctxRef.current && ctxRef.current.state !== 'closed') ctxRef.current.close().catch(() => {})
    ctxRef.current = null
    setListening(false)
    setCurrentNote(null)
  }, [])

  const reset = useCallback(() => {
    histRef.current = new Array(12).fill(0)
    sampleCountRef.current = 0
    prevPcRef.current = -1
    runLenRef.current = 0
    setSamples(0)
    setBest(null)
    setAlt(null)
  }, [])

  useEffect(() => () => stop(), [stop])

  const start = useCallback(async () => {
    setError(null)
    reset()
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Microphone access isn’t available in this browser.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: false },
      })
      streamRef.current = stream
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AC()
      if (ctx.state === 'suspended') await ctx.resume()
      ctxRef.current = ctx
      const analyser = ctx.createAnalyser()
      // 4096 ≈ 93ms window: enough wave cycles to read low (male) voices clearly.
      analyser.fftSize = 4096
      analyserRef.current = analyser
      ctx.createMediaStreamSource(stream).connect(analyser)
      bufRef.current = new Float32Array(analyser.fftSize)
      setListening(true)

      const loop = () => {
        const a = analyserRef.current, b = bufRef.current, c = ctxRef.current
        if (!a || !b || !c) return
        a.getFloatTimeDomainData(b)
        const freq = detectPitch(b, c.sampleRate)
        const now = performance.now()
        if (freq > 0) {
          const midi = Math.round(12 * Math.log2(freq / 440) + 69)
          const pc = ((midi % 12) + 12) % 12
          // Only count a note once it's been held steady for a few frames, so
          // slides between notes and brief onsets don't skew the key estimate.
          if (pc === prevPcRef.current) runLenRef.current += 1
          else { prevPcRef.current = pc; runLenRef.current = 1 }
          if (runLenRef.current >= 3) {
            histRef.current[pc] += 1
            sampleCountRef.current += 1
          }
          if (now - lastNoteAtRef.current > 80) {
            lastNoteAtRef.current = now
            setCurrentNote(NOTE_NAMES[pc])
          }
        } else {
          prevPcRef.current = -1
          runLenRef.current = 0
          if (now - lastNoteAtRef.current > 400) {
            lastNoteAtRef.current = now
            setCurrentNote(null)
          }
        }
        // Recompute the key estimate a few times a second from everything heard so far.
        if (now - lastCalcRef.current > 400 && sampleCountRef.current > 8) {
          lastCalcRef.current = now
          const ranked = findKey(histRef.current)
          setBest(ranked[0])
          // Show a close runner-up (e.g. the relative major/minor) when it's nearly as likely.
          setAlt(ranked[1] && ranked[0].score - ranked[1].score < 0.08 ? ranked[1] : null)
          setSamples(sampleCountRef.current)
        }
        rafRef.current = requestAnimationFrame(loop)
      }
      rafRef.current = requestAnimationFrame(loop)
    } catch (e) {
      const name = (e as { name?: string })?.name
      if (name === 'NotAllowedError' || name === 'SecurityError') setError('Microphone permission was denied. Allow mic access and try again.')
      else if (name === 'NotFoundError') setError('No microphone was found on this device.')
      else setError('Couldn’t start. Check your microphone and try again.')
      stop()
    }
  }, [stop, reset])

  // Confidence grows with how much you've sung and how clear the match is.
  const confidence = best ? Math.max(0, Math.min(1, best.score)) : 0
  const enough = samples > 60
  const confLabel = !best ? '' : !enough ? 'Keep singing…' : confidence > 0.75 ? 'Confident' : confidence > 0.5 ? 'Likely' : 'Rough guess'

  return (
    <div className="glass-card p-4 space-y-4">
      <div className="flex items-center justify-between">
        <p className="section-label">Find your key</p>
        <span className="text-[11px] text-[var(--fg-subtle)]">{currentNote ? `hearing ${currentNote}` : listening ? 'listening…' : 'from your voice'}</span>
      </div>

      <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border)] px-4 py-6 text-center">
        {best ? (
          <>
            <p className="text-xs uppercase tracking-widest text-[var(--fg-subtle)]">You&apos;re singing in</p>
            <p className={cn('text-4xl font-bold leading-tight mt-1', enough ? 'text-[var(--fg)]' : 'text-[var(--fg-muted)]')}>{keyLabel(best)}</p>
            <div className="flex flex-wrap justify-center gap-1.5 mt-3">
              {scaleNotes(best).map((n) => (
                <span key={n} className="chip chip-accent text-xs">{n}</span>
              ))}
            </div>
            {alt && (
              <p className="text-xs text-[var(--fg-muted)] mt-3">or its relative — <span className="font-medium text-[var(--fg)]">{keyLabel(alt)}</span></p>
            )}
            {/* confidence bar */}
            <div className="mt-4 max-w-[220px] mx-auto">
              <div className="h-1.5 rounded-full bg-[var(--border)] overflow-hidden">
                <div className={cn('h-full rounded-full transition-[width] duration-300', confidence > 0.75 ? 'bg-[var(--success)]' : 'bg-accent-500')} style={{ width: `${Math.round(confidence * 100)}%` }} />
              </div>
              <p className="text-[11px] text-[var(--fg-subtle)] mt-1">{confLabel}</p>
            </div>

            {/* Harmonies — the diatonic chords of this key, with Nashville numbers */}
            <div className="mt-5 pt-4 border-t border-[var(--border)]">
              <p className="section-label mb-2">Chords in this key</p>
              <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
                {diatonicChords(best).map((ch) => (
                  <div key={ch.nash} className="rounded-lg bg-[var(--bg-card)] border border-[var(--border)] py-1.5">
                    <div className="text-sm font-semibold text-[var(--fg)] leading-tight">{ch.name}</div>
                    <div className="text-[10px] text-[var(--fg-subtle)]">{ch.nash}</div>
                  </div>
                ))}
              </div>
            </div>

            <button
              onClick={() => setApplyOpen(true)}
              className="mt-4 w-full py-3 rounded-xl text-sm font-semibold bg-[var(--accent-soft)] text-[var(--accent-fg)] border border-[var(--accent-border)] hover:brightness-105 transition"
            >
              Use this key for a song…
            </button>
          </>
        ) : (
          <>
            <p className="text-4xl font-bold text-[var(--fg-subtle)]">?</p>
            <p className="text-xs text-[var(--fg-muted)] mt-2">
              {listening ? 'Sing a line or run up a scale…' : 'Tap start, then sing a phrase or a scale'}
            </p>
          </>
        )}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2">
        <button
          onClick={listening ? stop : start}
          className={cn(
            'flex-1 py-4 rounded-2xl text-base font-bold flex items-center justify-center gap-3 transition-all duration-200',
            listening ? 'bg-red-500/15 border border-red-500/35 text-red-400 hover:bg-red-500/25' : 'bg-accent-600 text-white',
          )}
        >
          {listening ? <><Square className="w-5 h-5 fill-current" /> Stop</> : <><Mic className="w-5 h-5" /> Start</>}
        </button>
        {listening && (
          <button
            onClick={reset}
            aria-label="Start a fresh sample"
            className="w-14 shrink-0 rounded-2xl bg-[var(--bg-input)] border border-[var(--border)] flex items-center justify-center text-[var(--fg-muted)] hover:text-[var(--fg)]"
          >
            <RotateCcw className="w-5 h-5" />
          </button>
        )}
      </div>

      <p className="text-[11px] text-[var(--fg-subtle)] leading-relaxed">
        Sing a melody or run up and down a scale for a few seconds — the more you sing, the surer it gets. Audio never leaves your device.
      </p>

      {best && (
        <ApplyKeyModal
          open={applyOpen}
          onClose={() => setApplyOpen(false)}
          root={NOTE_NAMES[best.root]}
          minor={best.minor}
        />
      )}
    </div>
  )
}
