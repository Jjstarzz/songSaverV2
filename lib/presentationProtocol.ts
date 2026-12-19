/**
 * Messages exchanged between a presentation controller and the screens
 * (projector /present and stage monitor /stage) over a Supabase Realtime
 * broadcast channel named `present-<CODE>`.
 *
 *   controller → screens   'slide'          full PresentState (sent on every change)
 *   screens → controller   'request-state'  sent when a screen (re)connects; the
 *                                           controller replies with its latest
 *                                           state, so a projector opened or
 *                                           reloaded mid-service shows the
 *                                           current slide straight away
 */

import type { SupabaseClient } from '@supabase/supabase-js'

export const SLIDE_EVENT = 'slide'
export const REQUEST_STATE_EVENT = 'request-state'
/** controller/editor → Live Set viewers: the setlist changed, refetch it */
export const SET_CHANGED_EVENT = 'set-changed'
/** leader → Live Set viewers: a live announcement to show everyone */
export const MESSAGE_EVENT = 'live-message'

export const presentChannelName = (code: string) => `present-${code}`

/**
 * Deterministic presentation code for a service, so the Live Set view and a
 * leader presenting from that service share one channel without passing a
 * random code around. Not a secret — the channel only carries "what's on
 * screen" and "the set changed"; the actual data stays behind RLS.
 */
export const servicePresentCode = (serviceId: string) => `svc-${serviceId}`

/**
 * Fire-and-forget: tell anyone watching a service's Live Set that its setlist
 * changed, so they refetch. Opens the service channel, sends, and tears it
 * down shortly after (mirrors the one-off broadcast in the Scripture presenter).
 */
export async function broadcastSetChanged(
  supabase: SupabaseClient,
  serviceId: string,
) {
  try {
    const ch = supabase.channel(presentChannelName(servicePresentCode(serviceId)), { config: { broadcast: { ack: false } } })
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        ch.send({ type: 'broadcast', event: SET_CHANGED_EVENT, payload: {} })
        setTimeout(() => supabase.removeChannel(ch), 1000)
      }
    })
  } catch {
    // Best-effort: a failed broadcast must never block the edit itself.
  }
}

export interface StageSlide {
  /** Section name ("Chorus") — shown on the stage monitor only, never the projector */
  section: string
  lines: string
  title: string
}

export interface PresentState {
  blank: boolean
  lines: string
  translationLines?: string
  /** Song title, shown small in the corner of the projector */
  title: string
  /** Scripture reference ("John 3:16") — shown as a caption under the verse */
  reference?: string
  /** Section name for the stage monitor (not shown on the projector) */
  section?: string
  upNext?: StageSlide | null

  background: string
  fontSizeKey: string
  fontFamily: string
  textColor: string
  holdingImageUrl?: string
  screensaverEnabled?: boolean
  screensaverInterval?: number
  logoMode?: boolean

  /** @deprecated older controllers only — kept so a stale controller tab still renders scripture references */
  showSectionLabels?: boolean
}
