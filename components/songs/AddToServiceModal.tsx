'use client'

import { useState } from 'react'
import { CalendarDays, Check, Loader2 } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { useServices } from '@/hooks/useServices'
import { useSupabase } from '@/hooks/useSupabase'
import { useAuth } from '@/hooks/useAuth'
import { useRole } from '@/hooks/useRole'
import { toast } from '@/components/ui/Toaster'
import { SERVICE_TYPES } from '@/types/database'
import { formatDate, todayLocal } from '@/lib/utils'

/**
 * Pick one of the user's services to add a song to. Upcoming services are
 * listed first. On add, the service's current setlist is read live so we don't
 * double-add and the new row lands at the end.
 */
export function AddToServiceModal({ open, onClose, songId, songTitle }: {
  open: boolean
  onClose: () => void
  songId: string
  songTitle: string
}) {
  const supabase = useSupabase()
  const { user } = useAuth()
  const { isAdmin } = useRole()
  const { services, loading } = useServices()
  const [addingId, setAddingId] = useState<string | null>(null)
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set())

  const today = todayLocal()
  const editable = services.filter((s) => (!!user && s.created_by === user.id) || isAdmin)
  const upcoming = editable.filter((s) => s.date >= today).sort((a, b) => a.date.localeCompare(b.date))
  const past = editable.filter((s) => s.date < today).sort((a, b) => b.date.localeCompare(a.date))
  const ordered = [...upcoming, ...past]

  const add = async (svc: (typeof ordered)[number]) => {
    if (addingId) return
    setAddingId(svc.id)
    // Read the live setlist: avoids a double-add and puts the new row last.
    const { data: existing, error: readErr } = await supabase
      .from('service_songs')
      .select('song_id')
      .eq('service_id', svc.id)
    if (readErr) { toast.error('Could not add to service'); setAddingId(null); return }
    const rows = (existing ?? []) as { song_id: string }[]
    if (rows.some((r) => r.song_id === songId)) {
      toast.info('Already in that service')
      setAddedIds((prev) => new Set(prev).add(svc.id))
      setAddingId(null)
      return
    }
    const { error } = await supabase.from('service_songs').insert({
      service_id: svc.id,
      song_id: songId,
      order_index: rows.length,
      key_override: null,
    })
    setAddingId(null)
    if (error) { toast.error('Could not add to service'); return }
    toast.success(`Added to ${svc.theme || formatDate(svc.date)}`)
    setAddedIds((prev) => new Set(prev).add(svc.id))
  }

  return (
    <Modal open={open} onClose={onClose} title="Add to service" variant="sheet">
      <p className="text-sm text-[var(--fg-muted)] -mt-1 mb-3">
        Add &ldquo;{songTitle}&rdquo; to one of your services.
      </p>
      {loading ? (
        <p className="text-sm text-[var(--fg-subtle)] py-6 text-center">Loading services…</p>
      ) : ordered.length === 0 ? (
        <p className="text-sm text-[var(--fg-subtle)] py-6 text-center">
          You don&apos;t have any services yet. Create one from the Services tab, then add songs to it.
        </p>
      ) : (
        <ul className="space-y-2 max-h-[55vh] overflow-y-auto">
          {ordered.map((svc) => {
            const added = addedIds.has(svc.id)
            const count = svc.service_songs?.length ?? 0
            return (
              <li key={svc.id}>
                <button
                  type="button"
                  onClick={() => add(svc)}
                  disabled={!!addingId || added}
                  className="w-full flex items-center gap-3 p-3 min-h-[56px] rounded-xl text-left bg-[var(--bg-input)] hover:bg-[var(--bg-hover)] border border-[var(--border)] disabled:opacity-60"
                >
                  <CalendarDays aria-hidden className="w-4 h-4 text-[var(--fg-subtle)] shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium text-[var(--fg)] truncate">
                      {svc.theme || SERVICE_TYPES[svc.type]}
                    </span>
                    <span className="block text-xs text-[var(--fg-muted)]">
                      {formatDate(svc.date)} · {count} {count === 1 ? 'song' : 'songs'}
                    </span>
                  </span>
                  {added ? (
                    <Check aria-hidden className="w-4 h-4 text-[var(--success)] shrink-0" />
                  ) : addingId === svc.id ? (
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
