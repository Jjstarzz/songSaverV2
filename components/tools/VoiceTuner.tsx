'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Square } from 'lucide-react'
import { cn } from '@/lib/utils'

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** MIDI note number → frequency (A4 = 69 = 440 Hz). */
const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12)

/**
 * Autocorrelation pitch detector. Returns the fundamental frequency in Hz, or
 * -1 when the signal is too quiet or too noisy to read a clear pitch.
 * (Standard ACF approach: RMS gate, edge-trim, correlate, parabolic refine.)
 */
function detectPitch(buf: Float32Array, sampleRate: number): number {
  const SIZE = buf.length

  // Gate on loudness so silence doesn't register as a phantom note.
  let rms = 0
  for (let i = 0; i < SIZE; i++) rms += buf[i] * buf[i]
  rms = Math.sqrt(rms / SIZE)
  if (rms < 0.01) return -1

  // Trim near-silent edges to tighten the correlation window.
  const thres = 0.2
  let start = 0
  let end = SIZE - 1
  while (start < SIZE / 2 && Math.abs(buf[start]) < thres) start++
  while (end > SIZE / 2 && Math.abs(buf[end]) < thres) end--
  const trimmed = buf.subarray(start, end)
  const n = trimmed.length
  if (n < 2) return -1

  // Autocorrelation
  const c = new Float32Array(n)
  for (let lag = 0; lag < n; lag++) {
    let sum = 0
    for (let i = 0; i < n - lag; i++) sum += trimmed[i] * trimmed[i + lag]
    c[lag] = sum
  }

  // First dip past zero, then the highest peak after it = the period.
  let d = 0
  while (d < n - 1 && c[d] > c[d + 1]) d++
  let maxval = -1
  let maxpos = -1
  for (let i = d; i < n; i++) {
    if (c[i] > maxval) { maxval = c[i]; maxpos = i }
  }
  let T0 = maxpos
  if (T0 <= 0) return -1

  // Parabolic interpolation around the peak for sub-sample accuracy.
  const x1 = c[T0 - 1] ?? 0
  const x2 = c[T0]
  const x3 = c[T0 + 1] ?? 0
  const a = (x1 + x3 - 2 * x2) / 2
  const b = (x3 - x1) / 2
  if (a) T0 = T0 - b / (2 * a)

  const freq = sampleRate / T0
  // Keep to a sensible vocal/instrument range; reject sub-harmonics / noise.
  if (freq < 50 || freq > 2000) return -1
  return freq
}

interface Reading {
  note: string
  octave: number
  cents: number
  freq: number
}

function readingFromFreq(freq: number): Reading {
  const midi = Math.round(12 * (Math.log2(freq / 440)) + 69)
  const noteName = NOTE_NAMES[((midi % 12) + 12) % 12]
  const octave = Math.floor(midi / 12) - 1
  const cents = Math.floor(1200 * Math.log2(freq / midiToFreq(midi)))
  return { note: noteName, octave, cents, freq }
}

export function VoiceTuner() {
  const [listening, setListening] = useState(false)
  const [reading, setReading] = useState<Reading | null>(null)
  const [error, setError] = useState<string | null>(null)

  const ctxRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const rafRef = useRef<number | null>(null)
  const bufRef = useRef<Float32Array<ArrayBuffer> | null>(null)
  const lastUpdateRef = useRef(0)
  const smoothCentsRef = useRef(0)

  const stop = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    analyserRef.current = null
    if (ctxRef.current && ctxRef.current.state !== 'closed') ctxRef.current.close().catch(() => {})
    ctxRef.current = null
    setListening(false)
    setReading(null)
  }, [])

  // Always release the mic when the component goes away.
  useEffect(() => () => stop(), [stop])

  const start = useCallback(async () => {
    setError(null)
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
      analyser.fftSize = 2048
      analyserRef.current = analyser
      ctx.createMediaStreamSource(stream).connect(analyser)
      bufRef.current = new Float32Array(analyser.fftSize)
      setListening(true)

      const loop = () => {
        const a = analyserRef.current
        const b = bufRef.current
        const c = ctxRef.current
        if (!a || !b || !c) return
        a.getFloatTimeDomainData(b)
        const freq = detectPitch(b, c.sampleRate)
        const now = performance.now()
        // Throttle React updates to ~25fps and smooth the needle to cut jitter.
        if (now - lastUpdateRef.current > 40) {
          lastUpdateRef.current = now
          if (freq > 0) {
            const r = readingFromFreq(freq)
            smoothCentsRef.current = smoothCentsRef.current * 0.7 + r.cents * 0.3
            setReading({ ...r, cents: Math.round(smoothCentsRef.current) })
          } else {
            setReading(null)
          }
        }
        rafRef.current = requestAnimationFrame(loop)
      }
      rafRef.current = requestAnimationFrame(loop)
    } catch (e) {
      const name = (e as { name?: string })?.name
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setError('Microphone permission was denied. Allow mic access and try again.')
      } else if (name === 'NotFoundError') {
        setError('No microphone was found on this device.')
      } else {
        setError('Couldn’t start the tuner. Check your microphone and try again.')
      }
      stop()
    }
  }, [stop])

  const inTune = reading != null && Math.abs(reading.cents) <= 5
  // Needle position: -50..+50 cents → 0..100%
  const needlePct = reading ? Math.max(0, Math.min(100, (reading.cents + 50))) : 50

  return (
    <div className="glass-card p-4 space-y-4">
      <div className="flex items-center justify-between">
        <p className="section-label">Voice tuner</p>
        <span className="text-[11px] text-[var(--fg-subtle)]">Chromatic</span>
      </div>

      {/* Reading */}
      <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border)] px-4 py-6">
        <div className="flex flex-col items-center">
          <div
            aria-live="polite"
            className={cn(
              'text-6xl font-bold tabular-nums leading-none transition-colors',
              !listening ? 'text-[var(--fg-subtle)]' : inTune ? 'text-[var(--success)]' : 'text-[var(--fg)]',
            )}
          >
            {reading ? reading.note : '–'}
            {reading && <span className="text-2xl align-top text-[var(--fg-muted)] ml-0.5">{reading.octave}</span>}
          </div>
          <p className="mt-1 text-xs text-[var(--fg-muted)] tabular-nums h-4">
            {reading ? `${reading.freq.toFixed(1)} Hz` : listening ? 'Listening…' : 'Tap start and sing or play a note'}
          </p>
        </div>

        {/* Cents meter */}
        <div className="mt-5">
          <div className="relative h-10">
            {/* track */}
            <div className="absolute top-1/2 -translate-y-1/2 left-0 right-0 h-1.5 rounded-full bg-[var(--border)]" />
            {/* centre target */}
            <div className={cn('absolute top-1 bottom-1 left-1/2 -translate-x-1/2 w-0.5 rounded', inTune ? 'bg-[var(--success)]' : 'bg-[var(--fg-subtle)]')} />
            {/* needle */}
            <div
              className={cn(
                'absolute top-0 bottom-0 w-1 rounded-full -translate-x-1/2 transition-[left] duration-75',
                !reading ? 'opacity-0' : inTune ? 'bg-[var(--success)]' : 'bg-accent-400',
              )}
              style={{ left: `${needlePct}%` }}
            />
          </div>
          <div className="flex justify-between text-[10px] uppercase tracking-widest text-[var(--fg-subtle)] mt-1">
            <span>Flat</span>
            <span className={cn('tabular-nums', inTune && 'text-[var(--success)]')}>
              {reading ? (inTune ? 'In tune' : `${reading.cents > 0 ? '+' : ''}${reading.cents}¢`) : '0¢'}
            </span>
            <span>Sharp</span>
          </div>
        </div>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <button
        onClick={listening ? stop : start}
        className={cn(
          'w-full py-4 rounded-2xl text-base font-bold flex items-center justify-center gap-3 transition-all duration-200',
          listening ? 'bg-red-500/15 border border-red-500/35 text-red-400 hover:bg-red-500/25' : 'bg-accent-600 text-white',
        )}
      >
        {listening ? <><Square className="w-5 h-5 fill-current" /> Stop</> : <><Mic className="w-5 h-5" /> Start tuner</>}
      </button>

      <p className="text-[11px] text-[var(--fg-subtle)] leading-relaxed">
        Sing or play a steady note and watch the needle — centre and green means you’re in tune. Audio never leaves your device.
      </p>
    </div>
  )
}
