import { defineStore } from 'pinia'
import {
  provide,
  reactive,
  ref,
  useTemplateRef,
  watch,
  watchPostEffect,
  type InjectionKey,
  type Ref,
} from 'vue'
import { useRouter } from 'vue-router'

import type { useUserActivitiesFeed } from './useHome'

type Period = 'week' | 'month' | 'year'

interface FeedVisit {
  token: number
  path: string
  userId: string
  rideId: string
  destination: 'activity' | 'activity-create'
  top: number
  pages: number
  period: Period
  openNotes: string[]
}

/** Only home cards share their note choices. Profile cards stay independent. */
export const openNotesKey: InjectionKey<Set<string>> = Symbol('home notes')

const useFeedVisits = defineStore('feedVisits', {
  state: () => ({ nextToken: 0, entries: {} as Record<number, FeedVisit> }),
})

/**
 * Keep an in-memory reading position for each home entry, separate from ride data.
 * @param userId - Authenticated feed owner.
 * @param feed - Existing cursor query, including any still-cached pages.
 * @returns Period and navigation bindings for the home feed.
 */
export function useFeedReturn(
  userId: Ref<string | null>,
  feed: ReturnType<typeof useUserActivitiesFeed>,
) {
  const visits = useFeedVisits()
  const router = useRouter()
  const state = window.history.state
  const entry = state?.feedToken ? visits.entries[state.position] : null
  const saved =
    entry &&
    entry.token === state.feedToken &&
    entry.path === state.current &&
    entry.userId === userId.value &&
    state.forward ===
      router.resolve({ name: entry.destination, params: { id: entry.rideId } }).fullPath
      ? entry
      : null
  const period = ref<Period>(saved?.period ?? 'week')
  const openNotes = reactive(new Set(saved?.openNotes))
  provide(openNotesKey, openNotes)
  const home = useTemplateRef<HTMLElement>('home')
  const restoring = ref(!!saved)

  watch(userId, () => {
    restoring.value = false
    period.value = 'week'
    openNotes.clear()
  })

  function rememberRide(event: MouseEvent) {
    const link = event.currentTarget as HTMLElement
    const card = link.closest<HTMLElement>('[data-ride-id]')
    const current = window.history.state
    if (!card?.dataset.rideId || !current || !userId.value) return
    const token = ++visits.nextToken
    for (const key of Object.keys(visits.entries)) {
      if (Number(key) > current.position) delete visits.entries[Number(key)]
    }
    visits.entries[current.position] = {
      token,
      path: current.current,
      userId: userId.value,
      rideId: card.dataset.rideId,
      destination: link.hasAttribute('data-home-create') ? 'activity-create' : 'activity',
      top: card.getBoundingClientRect().top,
      pages: feed.data.value?.pages.length ?? 0,
      period: period.value,
      openNotes: [...openNotes],
    }
    window.history.replaceState({ ...current, feedToken: token }, '')
  }

  if (saved) {
    watchPostEffect((cleanup) => {
      if (!restoring.value || !home.value || feed.isPending.value) return
      const pages = feed.data.value?.pages.length ?? 0
      const card = home.value.querySelector<HTMLElement>(`[data-ride-id="${saved.rideId}"]`)
      if (!card) {
        // The query may have been collected during a long detail visit.
        if (feed.hasNextPage.value && !feed.isError.value && pages < saved.pages) {
          if (!feed.isFetching.value) void feed.fetchNextPage()
        } else restoring.value = false
        return
      }
      // Let the router restore its pixel offset, then account for changes above the card.
      const frame = requestAnimationFrame(() => {
        restoring.value = false
        if (!card.isConnected || document.activeElement !== document.body) return
        const delta = card.getBoundingClientRect().top - saved.top
        if (Math.abs(delta) >= 1) window.scrollBy(0, delta)
        card
          .querySelector<HTMLElement>(
            saved.destination === 'activity-create' ? '[data-home-create]' : '[data-ride-link]',
          )
          ?.focus({ preventScroll: true })
      })
      cleanup(() => cancelAnimationFrame(frame))
    })
  }

  return { period, restoring, rememberRide }
}
