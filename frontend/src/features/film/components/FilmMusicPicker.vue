<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Music, X } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'

import type { useFilmMusic } from '../composables/useFilmMusic'

const props = defineProps<{
  music: ReturnType<typeof useFilmMusic>
  exporting: boolean
}>()
const emit = defineEmits<{ beforeLoad: [] }>()
const { t } = useI18n()
const musicInput = ref<HTMLInputElement | null>(null)

async function onMusicFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  emit('beforeLoad')
  await props.music.load(file)
  input.value = ''
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <Label>{{ t('film.music.label') }}</Label>
    <div class="flex items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        :disabled="exporting || music.decoding.value"
        @click="musicInput?.click()"
      >
        <Music class="size-4" />
        {{
          music.decoding.value
            ? t('film.music.decoding')
            : music.fileName.value
              ? t('film.music.change')
              : t('film.music.pick')
        }}
      </Button>
      <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{
        music.fileName.value
      }}</span>
      <Button
        v-if="music.fileName.value || music.error.value"
        variant="ghost"
        size="icon"
        :aria-label="t('film.music.remove')"
        :title="t('film.music.remove')"
        :disabled="exporting || music.decoding.value"
        @click="music.clear()"
      >
        <X class="size-4" />
      </Button>
    </div>
    <slot />
    <p v-if="music.error.value" class="text-field-error" aria-live="polite">
      {{ t('film.music.decodeFailed') }}
    </p>
    <input ref="musicInput" type="file" accept="audio/*" class="hidden" @change="onMusicFile" />
  </div>
</template>
