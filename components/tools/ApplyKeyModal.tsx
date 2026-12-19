'use client'

import { useMemo, useState } from 'react'
import { Check, Loader2, Search } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { useSongs } from '@/hooks/useSongs'
import { useSupabase } from '@/hooks/useSupabase'
import { toast } from '@/components/ui/Toaster'

/**
 * Pick a song and set its key to the one just found by singing.
 * Writes the song's default_key + mode (subject to the usual RLS).
 */
export function ApplyKeyModal({ open, onClose, root, minor }: {
  open: boolean
  onClose: () => void
  root: string
  minor: boolean
}) {
  const supabase = useSupabase()
  const { songs, loading } = useSongs()
  const [query, setQuery] = useState('')
  const [savingId, setSavingId] = useState<string | null>(null)
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set())

  const keyText = `${root} ${minor ? 'minor' : 'major'}`

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q
      ? songs.filter((s) => s.title.toLowerCase().includes(q) || (s.artist ?? '').toLowerCase().includes(q))
      : songs
    return list.slice(0, 40)
  }, [songs, query])

  const apply = async (song: { id: string; title: string }) => {
    if (savingId) return
    setSavingId(song.id)
    const { error } = await supabase
      .from('songs')
      .update({ default_key: root, mode: minor ? 'minor' : 'major' })
      .eq('id', song.id)
    setSavingId(null)
    if (error) { toast.error('Could not update that song'); return }
    toast.success(`Set “${song.title}” to ${keyText}`)
    setDoneIds((prev) => new Set(prev).add(song.id))
  }

  return (
    <Modal open={open} onClose={onClose} title={`Set a song to ${keyText}`} variant="sheet">
      <div className="relative mb-3">
        <Search aria-hidden className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--fg-subtle)]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search songs"
          className="w-full bg-[var(--bg-input)] border border-[var(--border)] rounded-xl pl-9 pr-3 py-2.5 text-sm text-[var(--fg)] placeholder-[var(--fg-subtle)] focus:outline-none focus:border-accent-500/60"
        />
      </div>

      {loading ? (
        <p className="text-sm text-[var(--fg-subtle)] py-6 text-center">Loading songs…</p>
      ) : filtered.length === 0 ? (
        <p className="text-sm text-[var(--fg-subtle)] py-6 text-center">No songs found.</p>
      ) : (
        <ul className="space-y-2 max-h-[55vh] overflow-y-auto">
          {filtered.map((s) => {
            const done = doneIds.has(s.id)
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => apply(s)}
                  disabled={!!savingId}
                  className="w-full flex items-center gap-3 p-3 min-h-[56px] rounded-xl text-left bg-[var(--bg-input)] hover:bg-[var(--bg-hover)] border border-[var(--border)] disabled:opacity-60"
                >
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium text-[var(--fg)] truncate">{s.title}</span>
                    {s.artist && <span className="block text-xs text-[var(--fg-muted)] truncate">{s.artist}</span>}
                  </span>
                  {done ? (
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--success)] shrink-0"><Check className="w-4 h-4" /> {keyText}</span>
                  ) : savingId === s.id ? (
                    <Loader2 aria-hidden className="w-4 h-4 animate-spin text-[var(--fg-subtle)] shrink-0" />
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}
