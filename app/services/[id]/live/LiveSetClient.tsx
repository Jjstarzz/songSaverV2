'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Radio, Megaphone, Send, X, Pencil } from 'lucide-react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { useService } from '@/hooks/useServices'
import { useUserSongKeys } from '@/hooks/useUserSongKeys'
import { useSupabase } from '@/hooks/useSupabase'
import { useAuth } from '@/hooks/useAuth'
import { useRole } from '@/hooks/useRole'
import { ReadingControls } from '@/components/songs/LyricsViewer'
import { Skeleton } from '@/components/ui/Skeleton'
import { toast } from '@/components/ui/Toaster'
import { parseLyrics } from '@/lib/parseLyrics'
import { formatKey, MUSICAL_KEYS, SERVICE_TYPES } from '@/types/database'
import { cn, goBack } from '@/lib/utils'
import {
  presentChannelName,
  servicePresentCode,
  broadcastSetChanged,
  SLIDE_EVENT,
  SET_CHANGED_EVENT,
  REQUEST_STATE_EVENT,
  MESSAGE_EVENT,
  type PresentState,
} from '@/lib/presentationProtocol'

interface LiveMessage { id: string; text: string }

interface Row {
  id: string
  song_id: string
  key_override: string | null
  slot_label?: string | null
  songs: {
    id: string
    title: string
    artist: string | null
    default_key: string | null
    preferred_key: string | null
    mode: 'major' | 'minor' | null
    original_language: string | null
    song_lyrics: { id: string; language: string; lyrics: string; is_default: boolean }[]
  }
}

/** Normalise a section label for matching against the leader's current section. */
const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()

/**
 * Live Set — a follow-along view of a service. Shows every song with its lyrics,
 * highlights and scrolls to the song the leader is currently presenting, and
 * refetches the set when it's edited. Read-only; anyone who can open the service
 * can open this (visibility is enforced by RLS on the underlying fetch).
 */
export function LiveSetClient({ id }: { id: string }) {
  const router = useRouter()
  const supabase = useSupabase()
  const { user } = useAuth()
  const { isAdmin } = useRole()
  const { service, loading, refetch } = useService(id)
  const userKeys = useUserSongKeys()

  const canEdit = (!!user && service?.created_by === user.id) || isAdmin

  const rows = useMemo(
    () => ((service?.service_songs ?? []) as unknown as Row[]).filter((r) => r.songs),
    [service],
  )

  // Live-follow state, driven by the leader's broadcast
  const [connected, setConnected] = useState(false)
  const [activeTitle, setActiveTitle] = useState<string | null>(null)
  const [activeSection, setActiveSection] = useState<string | null>(null)
  const [blank, setBlank] = useState(false)
  const [hasLeader, setHasLeader] = useState(false)

  // Leader tools / announcements
  const [messages, setMessages] = useState<LiveMessage[]>([])
  const [draft, setDraft] = useState('')
  const [composerOpen, setComposerOpen] = useState(false)
  const [editingKeyFor, setEditingKeyFor] = useState<string | null>(null)
  const [savingKeyFor, setSavingKeyFor] = useState<string | null>(null)

  const cardRefs = useRef<Map<string, HTMLElement>>(new Map())
  const channelRef = useRef<RealtimeChannel | null>(null)
  const refetchRef = useRef(refetch)
  refetchRef.current = refetch

  // Subscribe to the service's live channel: follow the leader, catch set edits,
  // and receive live announcements.
  useEffect(() => {
    if (!id) return
    let ch: RealtimeChannel
    try {
      ch = supabase.channel(presentChannelName(servicePresentCode(id)), { config: { broadcast: { ack: false } } })
      channelRef.current = ch
      ch.on('broadcast', { event: SLIDE_EVENT }, ({ payload }: { payload: PresentState }) => {
        setHasLeader(true)
        setBlank(!!payload.blank)
        setActiveTitle(payload.title || null)
        setActiveSection(payload.section ?? null)
      })
      ch.on('broadcast', { event: SET_CHANGED_EVENT }, () => {
        refetchRef.current({ silent: true })
      })
      ch.on('broadcast', { event: MESSAGE_EVENT }, ({ payload }: { payload: { text?: string } }) => {
        const text = (payload?.text ?? '').toString().trim()
        if (text) setMessages((prev) => [...prev, { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, text }].slice(-4))
      })
      ch.subscribe((status) => {
        setConnected(status === 'SUBSCRIBED')
        // Ask any active presenter to resend its current slide, so a late
        // joiner lands on the right song immediately.
        if (status === 'SUBSCRIBED') ch.send({ type: 'broadcast', event: REQUEST_STATE_EVENT, payload: {} })
      })
    } catch {
      return
    }
    return () => { channelRef.current = null; supabase.removeChannel(ch) }
  }, [supabase, id])

  // Leader: change a song's key for this service, then tell everyone to refetch.
  const changeKey = async (rowId: string, keyOverride: string | null) => {
    setSavingKeyFor(rowId)
    setEditingKeyFor(null)
    const { error } = await supabase.from('service_songs').update({ key_override: keyOverride }).eq('id', rowId)
    setSavingKeyFor(null)
    if (error) { toast.error('Could not change the key'); return }
    await refetchRef.current({ silent: true })
    broadcastSetChanged(supabase, id)
  }

  // Leader: post a live announcement to everyone viewing the Live Set.
  const sendMessage = () => {
    const text = draft.trim()
    if (!text || !channelRef.current) return
    channelRef.current.send({ type: 'broadcast', event: MESSAGE_EVENT, payload: { text } })
    // Show it to the sender too (broadcast isn't echoed back to the sender).
    setMessages((prev) => [...prev, { id: `self-${Date.now()}`, text }].slice(-4))
    setDraft('')
    setComposerOpen(false)
  }

  // The row the leader is currently on (first title match).
  const activeRowId = useMemo(() => {
    if (!activeTitle) return null
    const match = rows.find((r) => norm(r.songs.title) === norm(activeTitle))
    return match?.id ?? null
  }, [activeTitle, rows])

  // Scroll the active song into view as the leader advances.
  useEffect(() => {
    if (!activeRowId) return
    const el = cardRefs.current.get(activeRowId)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [activeRowId])

  const close = () => goBack(router, `/services/${id}`)

  if (loading) {
    return (
      <div className="p-6 space-y-4 max-w-3xl mx-auto" aria-busy="true">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (!service || rows.length === 0) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-lg font-semibold text-[var(--fg)]">{service ? 'This setlist is empty' : 'Service not found'}</h1>
        <button type="button" onClick={close} className="h-11 px-4 rounded-xl border border-[var(--border-strong)] text-sm text-[var(--fg)]">
          Back to service
        </button>
      </div>
    )
  }

  const followingLabel = !connected
    ? 'Connecting…'
    : hasLeader
      ? (blank ? 'Live · leader paused' : 'Live · following the leader')
      : 'Live · waiting for the set to start'

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--bg)]">
      <header className="sticky-header-bg sticky top-0 z-30 border-b border-[var(--border)]">
        <div className="flex items-center gap-2 px-3 h-14 max-w-3xl mx-auto">
          <button type="button" onClick={close} aria-label="Back to service" className="w-11 h-11 shrink-0 flex items-center justify-center rounded-xl text-[var(--fg-muted)] hover:bg-[var(--bg-hover)]">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex-1 min-w-0">
            <p className="text-xs text-[var(--fg-subtle)] truncate">Live Set · {service.theme || SERVICE_TYPES[service.type]}</p>
            <h1 className="flex items-center gap-1.5 min-w-0 text-[15px] font-semibold text-[var(--fg)]">
              <Radio aria-hidden className={cn('w-4 h-4 shrink-0', connected && hasLeader && !blank ? 'text-[var(--success)]' : 'text-[var(--fg-subtle)]')} />
              {connected && hasLeader && !blank && <span aria-hidden className="w-1.5 h-1.5 shrink-0 rounded-full bg-[var(--success)] animate-pulse" />}
              <span className="truncate">{followingLabel}</span>
            </h1>
          </div>
        </div>
        {/* Jump to a song */}
        <nav aria-label="Songs in this setlist" className="max-w-3xl mx-auto px-3 pb-2 flex gap-1.5 overflow-x-auto no-scrollbar">
          {rows.map((r, i) => (
            <button
              key={r.id}
              type="button"
              onClick={() => cardRefs.current.get(r.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              aria-current={r.id === activeRowId ? 'true' : undefined}
              className={cn(
                'shrink-0 max-w-[180px] h-9 px-3 rounded-lg border text-sm truncate',
                r.id === activeRowId ? 'bg-accent-600 border-accent-600 text-white' : 'border-[var(--border)] text-[var(--fg-muted)]',
              )}
            >
              {i + 1}. {r.songs.title}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 w-full max-w-3xl mx-auto px-4 pt-4 pb-32 space-y-4">
        {/* Live announcements — anyone sees them; the leader can post them */}
        {(messages.length > 0 || canEdit) && (
          <div className="space-y-2">
            {messages.map((m) => (
              <div key={m.id} className="flex items-start gap-2 rounded-xl border border-accent-500/40 bg-accent-500/[0.08] px-3 py-2">
                <Megaphone aria-hidden className="w-4 h-4 text-accent-500 mt-0.5 shrink-0" />
                <p className="flex-1 text-sm text-[var(--fg)] break-words">{m.text}</p>
                <button type="button" onClick={() => setMessages((prev) => prev.filter((x) => x.id !== m.id))} aria-label="Dismiss message" className="shrink-0 text-[var(--fg-subtle)] hover:text-[var(--fg)]">
                  <X className="w-4 h-4" />
                </button>
              </div>
            ))}
            {canEdit && (composerOpen ? (
              <div className="flex gap-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') sendMessage(); if (e.key === 'Escape') setComposerOpen(false) }}
                  placeholder="Message everyone… (e.g. “Repeat the chorus”)"
                  autoFocus
                  maxLength={140}
                  className="flex-1 min-w-0 bg-[var(--bg-input)] border border-[var(--border)] rounded-xl px-3 py-2.5 text-sm text-[var(--fg)] placeholder-[var(--fg-subtle)] focus:outline-none focus:border-accent-500/60"
                />
                <button type="button" onClick={sendMessage} disabled={!draft.trim()} aria-label="Send message" className="shrink-0 px-4 rounded-xl bg-accent-600 text-white font-semibold disabled:opacity-50 inline-flex items-center gap-1.5">
                  <Send className="w-4 h-4" /> Send
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setComposerOpen(true)} className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-dashed border-[var(--border-strong)] text-sm text-[var(--fg-muted)] hover:text-[var(--fg)]">
                <Megaphone className="w-4 h-4" /> Post a message to everyone
              </button>
            ))}
          </div>
        )}

        <div className="flex justify-end">
          <ReadingControls />
        </div>
        {rows.map((r, i) => {
          const song = r.songs
          const isActive = r.id === activeRowId
          const key = r.key_override || userKeys[song.id] || song.preferred_key || song.default_key
          const lyric = (song.song_lyrics ?? []).find((l) => l.is_default) ?? (song.song_lyrics ?? [])[0]
          const sections = lyric ? parseLyrics(lyric.lyrics) : []

          return (
            <section
              key={r.id}
              ref={(el) => { if (el) cardRefs.current.set(r.id, el); else cardRefs.current.delete(r.id) }}
              aria-current={isActive ? 'true' : undefined}
              className={cn(
                'scroll-mt-28 rounded-2xl border p-4 transition-colors',
                isActive ? 'border-accent-500/70 bg-accent-500/[0.06] ring-1 ring-accent-500/40' : 'border-[var(--border)] bg-[var(--bg-card)]',
              )}
            >
              <div className="flex items-start justify-between gap-3 mb-2">
                <div className="min-w-0">
                  {r.slot_label && <p className="text-xs font-semibold uppercase tracking-wide text-[var(--fg-subtle)]">{r.slot_label}</p>}
                  <h2 className="text-xl font-semibold text-[var(--fg)] break-words">
                    <span className="text-[var(--fg-subtle)] font-normal mr-1.5">{i + 1}.</span>{song.title}
                  </h2>
                  {song.artist && <p className="text-sm text-[var(--fg-muted)]">{song.artist}</p>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isActive && !blank && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--success)]">
                      <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-[var(--success)] animate-pulse" /> Now
                    </span>
                  )}
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => setEditingKeyFor(editingKeyFor === r.id ? null : r.id)}
                      disabled={savingKeyFor === r.id}
                      className="chip chip-accent shrink-0 inline-flex items-center gap-1 disabled:opacity-60"
                    >
                      {key ? formatKey(key, song.mode) : 'Set key'}
                      <Pencil aria-hidden className="w-3 h-3 opacity-70" />
                    </button>
                  ) : (
                    key && <span className="chip chip-accent shrink-0">{formatKey(key, song.mode)}</span>
                  )}
                </div>
              </div>

              {canEdit && editingKeyFor === r.id && (
                <div className="mb-3 -mt-1 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => changeKey(r.id, null)}
                    className={cn('h-8 px-2.5 rounded-lg text-xs border', !r.key_override ? 'bg-accent-600 border-accent-600 text-white' : 'border-[var(--border)] text-[var(--fg-muted)]')}
                  >
                    Default
                  </button>
                  {MUSICAL_KEYS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => changeKey(r.id, k)}
                      className={cn('h-8 min-w-9 px-2 rounded-lg text-xs border', r.key_override === k ? 'bg-accent-600 border-accent-600 text-white' : 'border-[var(--border)] text-[var(--fg-muted)]')}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              )}

              {sections.length > 0 ? (
                <div className="space-y-3" style={{ fontSize: 'calc(1rem * var(--lyrics-scale, 1))' }}>
                  {sections.map((sec, si) => {
                    const secActive = isActive && !blank && activeSection != null && norm(sec.label) === norm(activeSection)
                    return (
                      <div
                        key={si}
                        className={cn('rounded-lg', secActive && 'bg-accent-500/10 -mx-2 px-2 py-1')}
                      >
                        {sec.label && (
                          <p className={cn('text-xs font-semibold uppercase tracking-wide mb-1', secActive ? 'text-accent-500' : 'text-[var(--fg-subtle)]')}>
                            {sec.label}
                          </p>
                        )}
                        <p className="whitespace-pre-wrap leading-relaxed text-[var(--fg)]">{sec.content}</p>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="text-sm text-[var(--fg-subtle)] italic">No lyrics saved for this song yet.</p>
              )}
            </section>
          )
        })}
      </main>
    </div>
  )
}
