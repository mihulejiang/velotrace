import { computed, ref, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useToasts } from '@/composables/useToasts'
import { useI18n } from 'vue-i18n'
import type { Activity } from '@/features/activities/types'
import { POSTER_FIELD_KEYS, POSTER_TEMPLATES } from '../utils/posterFields'
import { POSTER_SIZES } from '../utils/posterLayout'
import { POSTER_MAP_STYLES } from '../utils/posterMapStyles'

function validSettings(kind: 'set' | 'poster', settings: Record<string, unknown>) {
  if (kind === 'set') {
    const { order, notes } = settings
    return (
      Array.isArray(order) &&
      order.length > 0 &&
      order.length === new Set(order).size &&
      order.every((page) =>
        ['cover', 'route', 'data', 'charts', 'story', 'highlights'].includes(page),
      ) &&
      Array.isArray(notes) &&
      notes.length <= 3 &&
      notes.every(
        (note) =>
          typeof note?.text === 'string' &&
          note.text.length <= 44 &&
          Number.isFinite(note.metres) &&
          note.metres >= 0 &&
          (note.originalIndex == null ||
            (Number.isSafeInteger(note.originalIndex) && note.originalIndex >= 0)),
      )
    )
  }
  const { entries, routeOffset } = settings
  return (
    Array.isArray(entries) &&
    entries.every(
      (entry) =>
        typeof entry?.label === 'string' &&
        typeof entry.value === 'string' &&
        (entry.key === 'custom' || POSTER_FIELD_KEYS.includes(entry.key)),
    ) &&
    !!routeOffset &&
    typeof routeOffset === 'object' &&
    'x' in routeOffset &&
    Number.isFinite(routeOffset.x) &&
    'y' in routeOffset &&
    Number.isFinite(routeOffset.y) &&
    POSTER_SIZES.some((s) => s.id === settings.sizeId) &&
    POSTER_MAP_STYLES.some((s) => s.id === settings.mapStyleId) &&
    (settings.templateId === null || POSTER_TEMPLATES.some((t) => t.id === settings.templateId)) &&
    ['grid', 'hero', 'strip'].some((layout) => layout === settings.layout) &&
    ['map', 'photo', 'local', 'color', 'transparent'].some((bg) => bg === settings.background) &&
    ['magazine', 'sticker', 'route', 'standard'].some((id) => id === settings.edition) &&
    ['2d', '3d'].some((mode) => mode === settings.routeMode) &&
    ['light', 'dark'].some((tone) => tone === settings.textTheme)
  )
}

/**
 * Restore only editing options in this tab. Automatic titles, photos and ride data
 * stay out of storage. Changing the public scope never revives a previous title.
 */
export function usePosterDraft(
  kind: 'poster' | 'set',
  scopeKey: Readonly<Ref<string | null>>,
  source: Readonly<Ref<Activity | null | undefined>>,
  activity: Readonly<Ref<Activity | undefined>>,
  ready: Readonly<Ref<boolean>>,
  settings: Record<string, Ref<unknown>>,
  initialize: () => void,
) {
  const route = useRoute()
  const { data: user } = useCurrentUser()
  const { t } = useI18n()
  const toasts = useToasts()
  const override = ref<string | null>(null)
  const title = computed({
    get: () => override.value ?? activity.value?.name ?? '',
    set: (value: string) => {
      override.value = value
    },
  })
  // Public editors remain usable before identity resolves. Never read, migrate
  // or replace anonymous drafts left in this tab by another viewer.
  const viewerId = computed(() =>
    user.value?.id && user.value.id !== 'guest' ? user.value.id : null,
  )
  const context = computed(() =>
    JSON.stringify([
      viewerId.value,
      source.value?.userId,
      source.value?.id,
      route.query?.fromM,
      route.query?.toM,
      route.query?.fromIndex,
      route.query?.toIndex,
      route.query?.template,
    ]),
  )
  const key = computed(() =>
    source.value && scopeKey.value && ready.value
      ? 'velotrace.' + kind + '.v1.' + context.value + '.' + scopeKey.value
      : null,
  )
  let activeKey: string | null = null
  let loadedContext: string | null = null
  let warned = false
  const warn = () => {
    if (!warned) toasts.error(t('poster.draftError'))
    warned = true
  }
  const state = () =>
    Object.fromEntries(Object.entries(settings).map(([key, field]) => [key, field.value]))
  const defaults = structuredClonePlain(state())
  const clear = () => {
    override.value = null
    for (const [key, value] of Object.entries(structuredClonePlain(defaults)))
      settings[key]!.value = value
  }
  watch(
    [key, context],
    ([next]) => {
      const switched = loadedContext !== context.value
      if (!next) {
        // A different viewer may have no visible range. Clear private text
        // immediately even when there is no new draft to load.
        if (switched && loadedContext !== null) {
          activeKey = null
          loadedContext = null
          clear()
        }
        return
      }
      if (next === activeKey) return
      loadedContext = context.value
      activeKey = next
      if (!switched) {
        if (override.value && source.value?.name && override.value.includes(source.value.name))
          override.value = null
        return
      }
      override.value = null
      const reset = () => {
        clear()
        initialize()
      }
      let saved: string | null = null
      try {
        saved = viewerId.value ? sessionStorage.getItem(next) : null
        if (saved === null) {
          reset()
          return
        }
        const draft = JSON.parse(saved)
        for (const [key, initial] of Object.entries(defaults)) {
          const value = draft.settings[key]
          if (
            Array.isArray(initial)
              ? !Array.isArray(value)
              : initial !== null && typeof value !== typeof initial
          ) {
            throw new Error('invalid draft')
          }
        }
        if (!validSettings(kind, draft.settings)) throw new Error('invalid draft settings')
        for (const key of Object.keys(settings)) settings[key]!.value = draft.settings[key]
        if (
          typeof draft.title === 'string' &&
          !(source.value?.name && draft.title.includes(source.value.name))
        )
          override.value = draft.title
      } catch {
        reset()
        warn()
        if (saved !== null) {
          try {
            sessionStorage.removeItem(next)
          } catch {
            // Editing remains available when storage becomes read-only.
          }
        }
      }
    },
    { immediate: true },
  )
  watch(
    [state, override, key],
    () => {
      if (!viewerId.value || !activeKey || activeKey !== key.value) return
      const name = source.value?.name
      const manual = override.value
      try {
        sessionStorage.setItem(
          activeKey,
          JSON.stringify({
            settings: state(),
            title: manual && name && manual.includes(name) ? null : manual,
          }),
        )
      } catch {
        warn()
      }
    },
    { deep: true },
  )
  return { title, viewerId, editorContext: context, exportKey: key }
}

function structuredClonePlain(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value))
}
