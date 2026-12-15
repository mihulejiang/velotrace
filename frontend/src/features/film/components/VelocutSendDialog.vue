<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { useToasts } from '@/composables/useToasts'

import {
  bridgeErrorMessage,
  checkBridge,
  listEpisodes,
  sendFilm,
  type VelocutEpisode,
} from '../services/velocutBridge'

/** Sends the exported film to the VeloCut episode the user picks. */
const open = defineModel<boolean>('open', { required: true })

const props = defineProps<{
  /** VeloCut origin. */
  base: string
  /** Optional activity the film is of; used to prioritize and label matching episodes. */
  activityId?: string | null
  /** The exported film and its file name. */
  film: { blob: Blob; filename: string }
}>()

const { t } = useI18n()
const toasts = useToasts()

const loading = ref(false)
const episodes = shallowRef<VelocutEpisode[]>([])
const sending = ref<string | null>(null)
let controller: AbortController | null = null
const pendingOverwrite = ref<VelocutEpisode | null>(null)
const overwriteConfirmOpen = computed({
  get: () => pendingOverwrite.value !== null,
  set: (value: boolean) => {
    if (!value) pendingOverwrite.value = null
  },
})

function onPickEpisode(episode: VelocutEpisode): void {
  if (episode.hasFilm) {
    pendingOverwrite.value = episode
    return
  }
  void send(episode)
}

function confirmOverwrite(): void {
  const episode = pendingOverwrite.value
  pendingOverwrite.value = null
  if (episode) void send(episode)
}

function fail(error: unknown): void {
  const { key, detail } = bridgeErrorMessage(error)
  toasts.error(t(`film.velocut.errors.${key}`, { url: props.base, detail }))
}

function cancelled(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted || (error instanceof DOMException && error.name === 'AbortError')
}

async function load(signal: AbortSignal): Promise<void> {
  loading.value = true
  episodes.value = []
  try {
    await checkBridge(props.base, signal)
    if (signal.aborted) return
    const result = await listEpisodes(props.base, props.activityId, signal)
    if (!signal.aborted) episodes.value = result
  } catch (error) {
    if (cancelled(signal, error)) return
    fail(error)
    open.value = false
  } finally {
    if (!signal.aborted) loading.value = false
  }
}

async function send(episode: VelocutEpisode): Promise<void> {
  if (!controller) return
  const { signal } = controller
  sending.value = episode.name
  try {
    await sendFilm(props.base, episode.name, props.film.filename, props.film.blob, signal)
    if (signal.aborted) return
    toasts.success(t('film.velocut.sent', { episode: episode.title }))
    open.value = false
  } catch (error) {
    if (!cancelled(signal, error)) fail(error)
  } finally {
    if (!signal.aborted) sending.value = null
  }
}

const normalizedActivityId = computed(() =>
  props.activityId ? props.activityId.toLowerCase() : null,
)

function isThisRide(episode: VelocutEpisode): boolean {
  return normalizedActivityId.value !== null && episode.activityId === normalizedActivityId.value
}

watch(
  open,
  (value) => {
    if (value) {
      controller = new AbortController()
      void load(controller.signal)
    } else {
      controller?.abort()
      controller = null
      sending.value = null
      pendingOverwrite.value = null
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-w-md" :close-label="t('film.velocut.close')">
      <DialogHeader>
        <DialogTitle>{{ t('film.velocut.sendTitle') }}</DialogTitle>
        <DialogDescription>{{
          t('film.velocut.sendHint', { file: film.filename })
        }}</DialogDescription>
      </DialogHeader>
      <div v-if="loading" class="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner size="sm" />
        {{ t('film.velocut.connecting') }}
      </div>
      <p v-else-if="episodes.length === 0" class="text-xs text-muted-foreground">
        {{ t('film.velocut.noEpisodes') }}
      </p>
      <ul v-else class="flex max-h-72 flex-col gap-1 overflow-y-auto">
        <li v-for="ep in episodes" :key="ep.name">
          <Button
            variant="outline"
            size="sm"
            class="h-auto w-full justify-between gap-2 py-1.5 text-start"
            :disabled="sending !== null"
            @click="onPickEpisode(ep)"
          >
            <span class="flex min-w-0 flex-col">
              <span class="truncate">{{ ep.title }}</span>
              <span
                v-if="isThisRide(ep) || ep.hasFilm"
                class="truncate text-xs text-muted-foreground"
                >{{
                  [
                    isThisRide(ep) ? t('film.velocut.thisRide') : '',
                    ep.hasFilm ? t('film.velocut.hasFilm') : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                }}</span
              >
            </span>
            <span v-if="sending === ep.name" class="flex items-center gap-1 text-xs">
              <Spinner size="sm" />
              {{ t('film.velocut.sending') }}
            </span>
          </Button>
        </li>
      </ul>
    </DialogContent>
  </Dialog>
  <ConfirmDialog
    v-model:open="overwriteConfirmOpen"
    :title="t('film.velocut.overwriteTitle')"
    :description="
      t('film.velocut.overwriteDescription', { episode: pendingOverwrite?.title ?? '' })
    "
    :confirm-label="t('film.velocut.overwriteConfirm')"
    :cancel-label="t('film.confirm.cancel')"
    :close-label="t('film.velocut.close')"
    :pending="sending !== null"
    @confirm="confirmOverwrite"
  />
</template>
