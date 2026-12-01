import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

/**
 * A number that counts up to `target` with an ease-out over `durationMs`, from
 * wherever it stands, each time the target changes. Lands at once when the user
 * asks for reduced motion.
 *
 * @param target - The value to reach.
 * @param durationMs - Length of the count.
 * @returns The value to display.
 */
export function useCountUp(target: Ref<number>, durationMs = 900): Ref<number> {
  const shown = ref(0)
  let frame: number | null = null

  const reduced = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  function run(to: number): void {
    if (frame !== null) cancelAnimationFrame(frame)
    if (reduced() || typeof requestAnimationFrame !== 'function') {
      shown.value = to
      return
    }
    const from = shown.value
    const start = performance.now()
    const step = (now: number) => {
      const f = Math.min(1, (now - start) / durationMs)
      shown.value = from + (to - from) * (1 - (1 - f) ** 3)
      frame = f < 1 ? requestAnimationFrame(step) : null
    }
    frame = requestAnimationFrame(step)
  }

  watch(target, run, { immediate: true })
  onBeforeUnmount(() => {
    if (frame !== null) cancelAnimationFrame(frame)
  })
  return shown
}
