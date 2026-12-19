import type { ObjectDirective } from 'vue'
import { resolveImageSource } from '@/components/ui/image/imageSource'
import { apiFetch } from '@/services/http'

const pending = new WeakMap<HTMLImageElement, () => void>()

/** Remote URLs load normally. Local photos receive a fresh blob URL when their image becomes visible. */
export function setPhotoSource(img: HTMLImageElement, source: string) {
  pending.get(img)?.()
  if (!/^\/activities\/heatmap\/photos\/[^/]+\/url$/.test(source)) {
    img.src = resolveImageSource(source)
    return
  }
  img.removeAttribute('src')
  let observer: IntersectionObserver | undefined
  let active = true
  pending.set(img, () => {
    active = false
    observer?.disconnect()
    pending.delete(img)
  })
  async function load() {
    observer?.disconnect()
    try {
      const { url } = await apiFetch<{ url: string }>(source)
      if (active) {
        img.loading = 'eager'
        img.src = url
      }
    } catch {
      if (active) img.dispatchEvent(new Event('error'))
    } finally {
      if (active) pending.delete(img)
    }
  }
  if (img.loading === 'lazy' && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void load()
      },
      { rootMargin: '200px' },
    )
    observer.observe(img)
  } else void load()
}

/** Release deferred reads when a gallery tile or lightbox changes photos. */
export const vPhotoSource: ObjectDirective<HTMLImageElement, string> = {
  mounted(img, { value }) {
    setPhotoSource(img, value)
  },
  updated(img, { value, oldValue }) {
    if (value !== oldValue) setPhotoSource(img, value)
  },
  beforeUnmount(img) {
    pending.get(img)?.()
  },
}
