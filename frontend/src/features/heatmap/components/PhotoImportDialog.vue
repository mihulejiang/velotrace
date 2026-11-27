<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQuery } from '@tanstack/vue-query'
import { Bike, FolderOpen, ImagePlus, MapPinOff, Monitor, Smartphone } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { todayIsoDate } from '@/utils/datetime'
import { usePhotoImport } from '../composables/usePhotoImport'
import { fetchRideWindows } from '../services/footprintPhotos'
import { resolveImportRange, type ImportRangePreset } from '../utils/photoImport'

const open = defineModel<boolean>('open', { required: true })

const { t } = useI18n()
const { state, run, cancel, reset } = usePhotoImport()

const photoInput = ref<HTMLInputElement | null>(null)
const folderInput = ref<HTMLInputElement | null>(null)
const dragging = ref(false)

/** Picker accept list: images plus iPhone HEIC, which some platforms report without a MIME type. */
const ACCEPT = 'image/*,.heic,.heif'

onMounted(() => {
  // Not a standard attribute (no typing for it): set at runtime. Chrome, Edge, Safari and Firefox support it.
  folderInput.value?.setAttribute('webkitdirectory', '')
})

const running = computed(() => state.phase === 'running')
const finished = computed(() => ['done', 'cancelled', 'error'].includes(state.phase))
const percent = computed(() =>
  state.total > 0 ? Math.round((state.processed / state.total) * 100) : 0,
)

// --- Which photos count: those taken during a ride inside this range ---
const rangePreset = ref<ImportRangePreset>('3m')
const customStart = ref('')
const customEnd = ref('')
const RANGE_PRESETS: readonly ImportRangePreset[] = ['1m', '3m', '6m', 'year', 'all', 'custom']
const rangeOptions = computed(() =>
  RANGE_PRESETS.map((value) => ({ value, label: t(`activities.heatmap.photos.range.${value}`) })),
)
const range = computed(() =>
  resolveImportRange(rangePreset.value, customStart.value, customEnd.value, todayIsoDate()),
)
const windowsQuery = useQuery({
  queryKey: computed(() => ['activities', 'heatmap', 'photos', 'ride-windows', range.value]),
  queryFn: () => fetchRideWindows(range.value),
  enabled: open,
  staleTime: 60_000,
})
const rideCount = computed(() => windowsQuery.data.value?.length ?? null)

const counters = computed(() =>
  [
    { key: 'imported', value: state.imported, tone: 'text-primary' },
    { key: 'duplicates', value: state.duplicates, tone: 'text-muted-foreground' },
    { key: 'outsideRide', value: state.outsideRide, tone: 'text-muted-foreground' },
    { key: 'outOfRange', value: state.outOfRange, tone: 'text-muted-foreground' },
    { key: 'noTime', value: state.noTime, tone: 'text-muted-foreground' },
    { key: 'noLocation', value: state.noLocation, tone: 'text-muted-foreground' },
    { key: 'unsupported', value: state.unsupported, tone: 'text-muted-foreground' },
    { key: 'failed', value: state.failed, tone: 'text-destructive' },
  ].filter((c) => c.value > 0 || ['imported', 'outsideRide'].includes(c.key)),
)

function start(files: readonly File[]): void {
  if (files.length === 0 || running.value || rideCount.value === 0) return
  void run(files, range.value)
}

function onPick(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  start(files)
}

/** Reads a dropped directory entry recursively. */
async function readEntry(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) {
    return new Promise((resolve) =>
      (entry as FileSystemFileEntry).file(
        (file) => resolve([file]),
        () => resolve([]),
      ),
    )
  }
  if (!entry.isDirectory) return []
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  const out: File[] = []
  // readEntries returns at most ~100 entries per call: read until it returns none.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([])),
    )
    if (batch.length === 0) break
    for (const child of batch) out.push(...(await readEntry(child)))
  }
  return out
}

async function onDrop(event: DragEvent): Promise<void> {
  dragging.value = false
  const items = Array.from(event.dataTransfer?.items ?? [])
  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e)
  if (entries.length > 0) {
    const nested = await Promise.all(entries.map(readEntry))
    start(nested.flat())
  } else {
    start(Array.from(event.dataTransfer?.files ?? []))
  }
}

// Closing mid-run stops reading new photos; batches already sent finish in the background.
watch(open, (isOpen) => {
  if (!isOpen && running.value) cancel()
  if (isOpen && finished.value) reset()
})
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-w-lg" :close-label="t('activities.heatmap.photos.close')">
      <DialogHeader>
        <DialogTitle>{{ t('activities.heatmap.photos.importTitle') }}</DialogTitle>
        <DialogDescription>{{
          t('activities.heatmap.photos.importDescription')
        }}</DialogDescription>
      </DialogHeader>

      <input
        ref="photoInput"
        type="file"
        multiple
        :accept="ACCEPT"
        class="hidden"
        @change="onPick"
      />
      <input ref="folderInput" type="file" multiple class="hidden" @change="onPick" />

      <!-- Date range: only photos taken during a ride in it are imported -->
      <div v-if="state.phase === 'idle'" class="flex flex-col gap-2">
        <Segmented
          v-model="rangePreset"
          size="sm"
          block
          class="bg-muted/60"
          :options="rangeOptions"
          :label="t('activities.heatmap.photos.rangeLabel')"
        />
        <div v-if="rangePreset === 'custom'" class="grid grid-cols-2 gap-2">
          <Input
            v-model="customStart"
            type="date"
            class="h-8"
            :aria-label="t('activities.list.filters.fromDate')"
          />
          <Input
            v-model="customEnd"
            type="date"
            class="h-8"
            :aria-label="t('activities.list.filters.toDate')"
          />
        </div>
        <p class="flex items-center gap-1.5 text-hint" aria-live="polite">
          <Bike class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span v-if="rideCount === null">{{ t('activities.heatmap.photos.ridesLoading') }}</span>
          <span v-else-if="rideCount === 0" class="text-destructive">{{
            t('activities.heatmap.photos.noRides')
          }}</span>
          <span v-else>{{
            t('activities.heatmap.photos.ridesInRange', { count: rideCount })
          }}</span>
        </p>
      </div>

      <!-- Pick / drop -->
      <div
        v-if="state.phase === 'idle'"
        class="flex flex-col items-center gap-3 rounded-2xl border border-dashed px-4 py-6 text-center transition-colors"
        :class="dragging ? 'border-primary bg-primary/10' : 'border-border'"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop"
      >
        <ImagePlus class="size-8 text-primary" aria-hidden="true" />
        <p class="hidden text-meta text-muted-foreground lg:block">
          {{ t('activities.heatmap.photos.dropHint') }}
        </p>
        <div class="flex flex-wrap justify-center gap-2">
          <Button :disabled="rideCount === 0" @click="photoInput?.click()">
            <ImagePlus class="size-4" aria-hidden="true" />
            {{ t('activities.heatmap.photos.pickPhotos') }}
          </Button>
          <Button
            variant="outline"
            class="hidden lg:inline-flex"
            :disabled="rideCount === 0"
            @click="folderInput?.click()"
          >
            <FolderOpen class="size-4" aria-hidden="true" />
            {{ t('activities.heatmap.photos.pickFolder') }}
          </Button>
        </div>
      </div>

      <!-- Where the location comes from, per platform -->
      <ul v-if="state.phase === 'idle'" class="flex flex-col gap-2 text-hint">
        <li class="flex gap-2">
          <Smartphone class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ t('activities.heatmap.photos.tipIos') }}</span>
        </li>
        <li class="flex gap-2">
          <Smartphone class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ t('activities.heatmap.photos.tipAndroid') }}</span>
        </li>
        <li class="flex gap-2">
          <Monitor class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ t('activities.heatmap.photos.tipDesktop') }}</span>
        </li>
      </ul>

      <!-- Progress and outcome -->
      <div v-if="state.phase !== 'idle'" class="flex flex-col gap-3" aria-live="polite">
        <div class="flex items-center justify-between text-meta">
          <span class="font-medium">
            {{
              running
                ? t('activities.heatmap.photos.progress', {
                    done: state.processed,
                    total: state.total,
                  })
                : t(`activities.heatmap.photos.phase.${state.phase}`)
            }}
          </span>
          <span class="tabular-nums text-muted-foreground">{{ percent }}%</span>
        </div>
        <div class="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            class="h-full rounded-full bg-primary transition-[width] duration-300"
            :style="{ width: `${percent}%` }"
          />
        </div>
        <dl class="grid grid-cols-3 gap-2 sm:grid-cols-4">
          <div v-for="c in counters" :key="c.key" class="rounded-xl bg-muted/60 px-2.5 py-2">
            <dt class="text-caption">{{ t(`activities.heatmap.photos.${c.key}`) }}</dt>
            <dd class="text-metric font-semibold tabular-nums" :class="c.tone">{{ c.value }}</dd>
          </div>
        </dl>
        <p
          v-if="finished && state.noLocation > 0"
          class="flex gap-2 rounded-xl bg-muted/60 px-3 py-2 text-hint"
        >
          <MapPinOff class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {{ t('activities.heatmap.photos.noLocationHint') }}
        </p>
        <div class="flex justify-end gap-2">
          <Button v-if="running" variant="outline" @click="cancel">
            {{ t('activities.heatmap.photos.cancel') }}
          </Button>
          <template v-else>
            <Button variant="outline" @click="reset">
              {{ t('activities.heatmap.photos.again') }}
            </Button>
            <Button @click="open = false">{{ t('activities.heatmap.photos.close') }}</Button>
          </template>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
