'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSupabase } from './useSupabase'
import { useAuth } from './useAuth'
import { Service, ServiceWithSongs } from '@/types/database'
import { batchFetchCreatorNames } from './useCreatorName'
import { getCached, setCached, onCacheClear } from '@/lib/listCache'
import { getOfflineService } from '@/lib/offlineDB'

const SERVICES_KEY = 'services'

export interface ServiceWithPreview extends Service {
  service_songs: { id: string; order_index: number; songs: { title: string; artist: string | null } }[]
  creator_name?: string | null
}

export function useServices() {
  const supabase = useSupabase()
  const { user, loading: authLoading } = useAuth()
  const userId = user?.id
  const [services, setServices] = useState<ServiceWithPreview[]>(() => getCached<ServiceWithPreview[]>(SERVICES_KEY) ?? [])
  const [loading, setLoading] = useState(() => getCached(SERVICES_KEY) === undefined)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => onCacheClear(() => { setServices([]); setLoading(true) }), [])

  const fetchServices = useCallback(async () => {
    if (!userId) {
      if (!authLoading) setLoading(false)
      return
    }
    if (getCached(SERVICES_KEY) === undefined) setLoading(true)
    // RLS returns own services + public services from others
    const { data, error: err } = await supabase
      .from('services')
      .select('*, service_songs(id, order_index, songs(title, artist))')
      .order('date', { ascending: false })

    if (err) { setError(err.message); setLoading(false); return }

    const list = (data ?? []) as any[]
    // Batch-fetch creator display names
    const nameMap = await batchFetchCreatorNames(supabase, list.map((s) => s.created_by))
    const next = list.map((s) => ({ ...s, creator_name: nameMap[s.created_by] ?? null })) as unknown as ServiceWithPreview[]
    setCached(SERVICES_KEY, next)
    setServices(next)
    setLoading(false)
  }, [supabase, userId, authLoading])

  useEffect(() => {
    fetchServices()
  }, [fetchServices])

  return { services, loading, error, refetch: fetchServices }
}

export function useService(id: string) {
  const supabase = useSupabase()
  const [service, setService] = useState<ServiceWithSongs | null>(null)
  const [loading, setLoading] = useState(true)
  const [live, setLive] = useState(false)
  // Unique channel suffix per hook instance, so two copies on the same client
  // (or React's dev double-mount) never collide on the same realtime topic.
  const instanceRef = useRef<string>()
  if (!instanceRef.current) instanceRef.current = Math.random().toString(36).slice(2)

  const fetchService = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true)
    const { data, error } = await supabase
      .from('services')
      .select('*, service_songs(*, songs(*, song_lyrics(id, language, lyrics, is_default)))')
      .eq('id', id)
      .order('order_index', { referencedTable: 'service_songs', ascending: true })
      .single()

    if (!error) setService(data as unknown as ServiceWithSongs)
    else if (typeof navigator !== 'undefined' && !navigator.onLine) {
      // Offline: use the service pack saved on this device, if any
      const saved = await getOfflineService<ServiceWithSongs>(id).catch(() => null)
      if (saved) setService(saved)
    }
    if (!opts?.silent) setLoading(false)
  }, [supabase, id])

  useEffect(() => {
    if (id) fetchService()
  }, [fetchService, id])

  // Live updates: when anyone edits this service's songs (or the service row),
  // refetch quietly so every open copy of the setlist stays in sync. Requires
  // Realtime to be enabled on the `service_songs` and `services` tables in
  // Supabase; if it isn't, no events arrive and the setlist behaves as before.
  useEffect(() => {
    if (!id) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const scheduleRefetch = () => {
      // Debounce: a single reorder fires several row updates in quick succession
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { fetchService({ silent: true }) }, 300)
    }
    const channel = supabase
      .channel(`service-${id}-${instanceRef.current}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'service_songs', filter: `service_id=eq.${id}` }, scheduleRefetch)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'services', filter: `id=eq.${id}` }, scheduleRefetch)
      .subscribe((status) => { setLive(status === 'SUBSCRIBED') })
    return () => {
      if (timer) clearTimeout(timer)
      setLive(false)
      supabase.removeChannel(channel)
    }
  }, [supabase, id, fetchService])

  return { service, loading, live, refetch: fetchService }
}
