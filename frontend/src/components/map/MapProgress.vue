<script setup lang="ts">
import { onUnmounted, ref, watchPostEffect } from 'vue'

const props = defineProps<{
  bars: readonly number[]
  max: number
  step: 'any' | 1
  label: string
  reading?: string
  progress?: number
  /** Positions in the same units as the slider. */
  ticks?: readonly number[]
  photoIndices?: readonly number[]
}>()

const emit = defineEmits<{
  begin: [event: PointerEvent | KeyboardEvent]
  end: []
  input: [event: Event]
}>()

const slider = ref<HTMLInputElement>()
const navigationKeys = [
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
]
let gesture: PointerEvent | KeyboardEvent | undefined

// One drag or key hold owns the clock until release, even outside the control.
function begin(event: PointerEvent | KeyboardEvent) {
  if (gesture) return
  if ('key' in event) {
    if (!navigationKeys.includes(event.key)) return
  } else {
    if (event.button > 0) return
    slider.value?.setPointerCapture?.(event.pointerId)
  }
  gesture = event
  window.addEventListener('blur', finish)
  emit('begin', event)
}

function release(event: PointerEvent | KeyboardEvent) {
  if (!gesture) return
  if ('key' in gesture) {
    if (!('key' in event) || event.key !== gesture.key) return
  } else if ('key' in event || event.pointerId !== gesture.pointerId) return
  finish()
}

function finish() {
  if (!gesture) return
  gesture = undefined
  window.removeEventListener('blur', finish)
  emit('end')
}

onUnmounted(() => window.removeEventListener('blur', finish))

// Keep the painted progress continuous even when keyboard input steps by sample.
function setPosition(value: number) {
  if (!slider.value) return
  slider.value.valueAsNumber = props.step === 'any' ? value : Math.round(value)
  slider.value.parentElement?.style.setProperty('--progress', (100 * value) / props.max + '%')
}
defineExpose({ setPosition })

watchPostEffect(() => {
  if (props.progress !== undefined) setPosition(props.progress)
})
</script>

<template>
  <div class="relative flex h-11 min-w-0 items-end lg:h-9">
    <div
      v-if="bars.length"
      v-memo="[bars]"
      aria-hidden="true"
      class="pointer-events-none absolute inset-x-0 top-1.5 bottom-3 flex items-end"
      :class="step === 'any' ? 'justify-around' : 'justify-between'"
    >
      <span
        v-for="(height, i) in bars"
        :key="i"
        class="max-w-2 min-w-0 rounded-t-sm bg-foreground/20"
        :style="{ height: height + '%', width: 65 / bars.length + '%' }"
      />
      <div
        class="played-bars absolute inset-0 flex items-end"
        :class="step === 'any' ? 'justify-around' : 'justify-between'"
      >
        <span
          v-for="(height, i) in bars"
          :key="i"
          class="max-w-2 min-w-0 rounded-t-sm bg-primary/65"
          :style="{ height: height + '%', width: 65 / bars.length + '%' }"
        />
      </div>
    </div>
    <div
      v-memo="[ticks, photoIndices, max, bars.length]"
      class="pointer-events-none absolute inset-x-0"
      :class="bars.length ? 'top-1 bottom-0' : 'inset-y-1/4'"
      aria-hidden="true"
    >
      <span
        v-for="tick in ticks"
        :key="tick"
        class="major-tick absolute inset-y-0 w-px bg-muted-foreground/40"
        :style="{ left: (100 * tick) / max + '%' }"
      />
      <span
        v-for="index in photoIndices"
        :key="'photo-' + index"
        class="photo-mark absolute top-0 size-1.5 -translate-x-1/2 rotate-45 rounded-xs bg-foreground ring-1 ring-card"
        :style="{ left: (100 * index) / max + '%' }"
      />
    </div>
    <div
      class="pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-muted-foreground/30"
      :class="bars.length ? 'bottom-2' : 'top-1/2'"
      aria-hidden="true"
    >
      <div class="played-track relative h-full rounded-full bg-primary">
        <span
          v-if="bars.length"
          class="absolute end-0 bottom-0 h-8 w-px bg-primary ring-1 ring-card/40 lg:h-7"
        />
        <span
          class="absolute end-0 top-1/2 size-3 translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary ring-1 ring-primary/60"
        />
      </div>
    </div>
    <input
      ref="slider"
      type="range"
      role="slider"
      min="0"
      :max="max"
      :step="step"
      class="absolute inset-0 size-full cursor-pointer touch-none appearance-none opacity-0"
      :aria-label="label"
      :aria-valuetext="reading"
      @pointerdown.stop="begin"
      @pointerup="release"
      @pointercancel="release"
      @lostpointercapture="release"
      @keydown="begin"
      @keyup="release"
      @blur="finish"
      @input="emit('input', $event)"
    />
  </div>
</template>

<style scoped>
@reference "../../assets/main.css";
.played-bars {
  clip-path: inset(0 calc(100% - var(--progress, 100%)) 0 0);
}
.played-track {
  width: var(--progress, 100%);
}
/* Match the native hit track to the full width of the painted timeline. */
input::-webkit-slider-thumb {
  appearance: none;
  width: 1px;
}
input::-moz-range-thumb {
  border: 0;
  width: 1px;
}
div:has(> input:focus-visible) {
  @apply rounded-input ring-2 ring-ring ring-offset-2 ring-offset-card;
}
</style>
