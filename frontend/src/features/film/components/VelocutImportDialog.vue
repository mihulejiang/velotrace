<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'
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
  downloadHighlightFiles,
  listHighlightExports,
  type HighlightExport,
} from '../services/velocutBridge'
import type { HighlightManifest } from '../utils/filmClips'

/** Lists VeloCut's highlight exports for the ride and downloads the one the user picks. */
const open = defineModel<boolean>('open', { required: true })

const props = defineProps<{
  /** VeloCut origin. */
  base: string
  /** The activity the film is of. */
  activityId: string
}>()

const emit = defineEmits<{
  /** The picked export's clips, downloaded, with its manifest. */
  imported: [files: File[], manifest: HighlightManifest]
}>()

const { t } = useI18n()
const toasts = useToasts()

const loading = ref(false)
const exports = shallowRef<HighlightExport[]>([])
const matched = ref(true)
const downloading = ref<string | null>(null)
const progress = ref(0)
let abort: AbortController | null = null

function fail(error: unknown): void {
  const { key, detail } = bridgeErrorMessage(error)
  toasts.error(t(`film.velocut.errors.${key}`, { url: props.base, detail }))
}

async function load(): Promise<void> {
  loading.value = true
  exports.value = []
  try {
    await checkBridge(props.base)
    const result = await listHighlightExports(props.base, props.activityId)
    exports.value = result.exports
    matched.value = result.matched
  } catch (error) {
    fail(error)
    open.value = false
  } finally {
    loading.value = false
  }
}

async function pick(exp: HighlightExport): Promise<void> {
  const key = `${exp.episode}/${exp.name}`
  downloading.value = key
  progress.value = 0
  abort = new AbortController()
  try {
    const files = await downloadHighlightFiles(
      props.base,
      exp,
      (share) => (progress.value = share),
      abort.signal,
    )
    emit('imported', files, exp.manifest)
    open.value = false
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) fail(error)
  } finally {
    downloading.value = null
    abort = null
  }
}

watch(
  open,
  (value) => {
    if (value) void load()
    else abort?.abort()
  },
  { immediate: true },
)
onBeforeUnmount(() => abort?.abort())
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-w-md" :close-label="t('film.velocut.close')">
      <DialogHeader>
        <DialogTitle>{{ t('film.velocut.importTitle') }}</DialogTitle>
        <DialogDescription>{{
          matched || loading ? t('film.velocut.importHint') : t('film.velocut.importUnmatched')
        }}</DialogDescription>
      </DialogHeader>
      <div v-if="loading" class="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner size="sm" />
        {{ t('film.velocut.connecting') }}
      </div>
      <p v-else-if="exports.length === 0" class="text-xs text-muted-foreground">
        {{ t('film.velocut.noExports') }}
      </p>
      <ul v-else class="flex max-h-72 flex-col gap-1 overflow-y-auto">
        <li v-for="exp in exports" :key="`${exp.episode}/${exp.name}`">
          <Button
            variant="outline"
            size="sm"
            class="h-auto w-full justify-between gap-2 py-1.5 text-start"
            :disabled="downloading !== null || exp.files.length === 0"
            @click="pick(exp)"
          >
            <span class="flex min-w-0 flex-col">
              <span class="truncate">{{ exp.manifest.episodeName || exp.episode }}</span>
              <span class="truncate text-xs text-muted-foreground">{{
                t('film.velocut.exportMeta', { n: exp.files.length, at: exp.exportedAt })
              }}</span>
            </span>
            <span
              v-if="downloading === `${exp.episode}/${exp.name}`"
              class="text-xs tabular-nums"
              >{{ t('film.velocut.downloading', { percent: Math.round(progress * 100) }) }}</span
            >
          </Button>
        </li>
      </ul>
    </DialogContent>
  </Dialog>
</template>
